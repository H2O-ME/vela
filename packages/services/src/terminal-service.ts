import { statSync } from "node:fs";
import { createRequire } from "node:module";
import type { IPty } from "@lydell/node-pty";
import { Emitter, type Event } from "@vela/rpc";
import { buildBaseEnv } from "#src/process.js";

/**
 * 终端领域服务：为 UI 提供真正的交互式 shell。
 *
 * 使用 `@lydell/node-pty` 而非官方 `node-pty`：后者是原生模块，需要 MSVC
 * 工具链编译且必须针对 Electron ABI rebuild；前者提供预编译二进制，安装即用。
 * 这是本项目"零原生编译"约束下的必要选择。
 *
 * 与 Agent 的 bash 工具的区别（刻意的边界）：
 * - bash 工具：Agent 调用，非交互、有超时、必须经权限裁决、输出回灌模型。
 * - terminal：用户直接操作，持久交互、无超时、不经 Agent、输入输出只走 UI。
 * 两者不共享会话也不共享输出，避免"Agent 看到用户终端里的密钥"这类泄漏。
 *
 * 输出用 `Emitter` 而不是回调：照 ZCode 的事件形制，`TerminalService`（服务层）
 * 只需把领域层的 `Event` 直接转出去，订阅生命周期由 RPC 层的 `listen` 管理。
 */

interface TerminalSession {
  id: string;
  process: IPty;
  dataEmitter: Emitter<string>;
  exitEmitter: Emitter<{ exitCode: number | null }>;
  initialOutput: string | null;
  exited: Promise<void>;
}

const DEFAULT_COLS = 100;
const DEFAULT_ROWS = 30;
const loadNativeModule = createRequire(import.meta.url);

export class TerminalService {
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly stopping = new Set<Promise<void>>();
  private closed = false;
  private counter = 0;

  async create(input: { rootPath: string; cols: number; rows: number }): Promise<{
    terminalId: string;
    shell: string;
  }> {
    if (this.closed) throw new Error("terminal.connection-closed");
    if (!statSync(input.rootPath, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error("终端工作目录不存在或无法访问。");
    }
    // 原生模块缺失时，只影响当前终端的创建；其它 Host 服务仍然可用。
    this.counter += 1;
    const terminalId = "term_" + String(this.counter);

    const shell = resolveShell();
    let pty: typeof import("@lydell/node-pty");
    try {
      pty = loadNativeModule("@lydell/node-pty");
    } catch (cause) {
      throw new Error("终端组件无法加载，请修复或重新安装 Vela。", { cause });
    }
    let child: IPty;
    try {
      child = pty.spawn(shell.file, shell.args, {
        name: "xterm-256color",
        cols: input.cols || DEFAULT_COLS,
        rows: input.rows || DEFAULT_ROWS,
        cwd: input.rootPath,
        env: buildBaseEnv() as Record<string, string>,
      });
    } catch (cause) {
      throw new Error(`无法启动 ${shell.file}。请检查 shell 路径与工作目录。 ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }

    const dataEmitter = new Emitter<string>();
    const exitEmitter = new Emitter<{ exitCode: number | null }>();

    let processExited!: () => void;
    const exited = new Promise<void>((resolve) => { processExited = resolve; });
    const session: TerminalSession = { id: terminalId, process: child, dataEmitter, exitEmitter, exited, initialOutput: "" };
    this.sessions.set(terminalId, session);
    const onData = child.onData((data) => {
      if (session.initialOutput !== null) {
        session.initialOutput = (session.initialOutput + data).slice(-64 * 1024);
      }
      dataEmitter.fire(data);
    });
    let reportEarlyExit: ((exitCode: number) => void) | undefined;
    const onExit = child.onExit((event) => {
      reportEarlyExit?.(event.exitCode);
      exitEmitter.fire({ exitCode: event.exitCode ?? null });
      this.sessions.delete(terminalId);
      onData.dispose();
      onExit.dispose();
      dataEmitter.dispose();
      exitEmitter.dispose();
      processExited();
    });

    // ConPTY 在工作线程接通管道后才启动 shell；初始 pid 为 0，此时仍可能创建失败。
    if (child.pid <= 0) {
      try {
        await new Promise<void>((resolve, reject) => {
          const poll = setInterval(() => { if (child.pid > 0) finish(); }, 20);
          const timeout = setTimeout(() => finish(new Error("终端启动超时。")), 10_000);
          reportEarlyExit = (code) => finish(new Error(`终端启动失败（退出码 ${code}）。`));
          function finish(error?: Error) {
            clearInterval(poll);
            clearTimeout(timeout);
            reportEarlyExit = undefined;
            if (error) reject(error);
            else resolve();
          }
        });
      } catch (error) {
        this.dispose(terminalId);
        throw error;
      }
    }

    // ZCode 的 terminal service create 同样把解析出的 shell 带回 UI：
    // 终端 tab 用它显示 shell 标签（PowerShell / bash / zsh…）。
    if (this.closed) throw new Error("terminal.connection-closed");
    return { terminalId, shell: shell.file };
  }

  write(terminalId: string, data: string): void {
    this.requireSession(terminalId).process.write(data);
  }

  resize(terminalId: string, cols: number, rows: number): void {
    this.requireSession(terminalId).process.resize(cols, rows);
  }

  dispose(terminalId: string): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    this.sessions.delete(terminalId);
    this.stopping.add(session.exited);
    void session.exited.then(() => this.stopping.delete(session.exited));
    try {
      session.process.kill();
    } catch {
      // 进程可能已自行退出；kill 失败不影响资源清理。
    }
  }

  async disposeAll(): Promise<void> {
    this.closed = true;
    for (const terminalId of [...this.sessions.keys()])
      this.dispose(terminalId);
    await Promise.all(this.stopping);
  }

  /** 该终端的输出流。 */
  onData(terminalId: string): Event<string> {
    const session = this.sessions.get(terminalId);
    if (!session) throw new Error("terminal.not-found");
    return (listener) => {
      const subscription = session.dataEmitter.event(listener);
      const initialOutput = session.initialOutput;
      session.initialOutput = null;
      if (initialOutput) listener(initialOutput);
      return subscription;
    };
  }

  /** 该终端的退出事件。 */
  onExit(terminalId: string): Event<{ exitCode: number | null }> {
    const session = this.sessions.get(terminalId);
    if (!session) throw new Error("terminal.not-found");
    return session.exitEmitter.event;
  }

  /**
   * 取会话，不存在则抛错。
   *
   * 命名刻意不用 `require`：那会遮蔽 Node 的 CommonJS `require`，
   * 让同一文件里的模块加载语义产生歧义，也容易被安全扫描误判为动态加载。
   */
  private requireSession(terminalId: string): TerminalSession {
    const session = this.sessions.get(terminalId);
    if (!session) throw new Error("terminal.not-found");
    return session;
  }
}

/**
 * 按平台选择默认 shell。
 *
 * Windows 用 PowerShell 并带 `-NoLogo`，避免每次启动多出一段横幅。
 * 其余平台用登录 shell，使 PATH 等环境与用户日常终端一致。
 */
function resolveShell(): { file: string; args: string[] } {
  if (process.platform === "win32") {
    return { file: "powershell.exe", args: ["-NoLogo"] };
  }
  return { file: process.env.SHELL ?? "/bin/bash", args: ["-l"] };
}

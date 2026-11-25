import { spawn } from "node:child_process";

/**
 * 进程执行封装。
 *
 * 全项目只有这一个地方直接 spawn 进程，好处是安全约束可以集中审计：
 * - 一律传 `args` 数组，绝不拼接命令行字符串（避免注入）。
 * - 一律 `shell: false`；需要 shell 语义的场景（bash 工具）是显式例外，
 *   并且必然经过用户权限裁决。
 * - 超时后先 SIGTERM，宽限后强杀；Windows 用 taskkill /T 结束整棵进程树。
 * - 输出在采集阶段截断，避免失控进程打满内存。
 *
 * 与 ZCode `git/providers/gitCommandProvider.ts` 同构，只是把"git 专用"
 * 提升成通用能力，供 git 与未来其他 CLI 复用。
 */

export interface RunProcessOptions {
  executable: string;
  args: readonly string[];
  cwd: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export interface RunProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  outputTruncated: boolean;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024;
const KILL_GRACE_MS = 2_000;

export class ProcessSpawnError extends Error {
  readonly executable: string;

  constructor(executable: string, cause: unknown) {
    super("Failed to start process");
    this.name = "ProcessSpawnError";
    this.executable = executable;
    this.cause = cause;
  }
}

export async function runProcess(options: RunProcessOptions): Promise<RunProcessResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const env = options.env ?? buildBaseEnv();

  return new Promise<RunProcessResult>((resolve, reject) => {
    const child = spawn(options.executable, [...options.args], {
      cwd: options.cwd,
      env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let outputTruncated = false;
    let timedOut = false;
    let settled = false;

    const append = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      const current = stream === "stdout" ? stdout : stderr;
      if (current.length + text.length > maxBytes) {
        outputTruncated = true;
        return;
      }
      if (stream === "stdout") stdout += text;
      else stderr += text;
    };

    const onStdout = append("stdout");
    const onStderr = append("stderr");
    child.stdout?.on("data", onStdout);
    child.stderr?.on("data", onStderr);

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      child.stdout?.off("data", onStdout);
      child.stderr?.off("data", onStderr);
      resolve({ stdout, stderr, exitCode, timedOut, outputTruncated });
    };

    const killTree = (): void => {
      if (child.pid === undefined) return;
      if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.on("error", () => child.kill());
        return;
      }
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!settled) child.kill("SIGKILL");
      }, KILL_GRACE_MS);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    const onAbort = (): void => killTree();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new ProcessSpawnError(options.executable, error));
    });

    child.on("close", (code) => finish(code));
  });
}

/**
 * 子进程基础环境：白名单继承。
 *
 * 不继承全部父进程环境——Host 进程内可能持有内部令牌，让外部命令读到它们
 * 等于绕过权限系统。需要额外变量的调用方显式传入 `env`。
 */
export function buildBaseEnv(): NodeJS.ProcessEnv {
  const allowed = [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "windir",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "COMSPEC",
    "SHELL",
    "LANG",
    "LC_ALL",
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  // Git 在非交互环境下必须禁用分页与交互提示，否则会挂起等待输入。
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_PAGER = "cat";
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}

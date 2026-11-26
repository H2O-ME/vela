import { spawn } from "node:child_process";
import { pickChildProcessEnv } from "@vela/shared";

/**
 * 进程执行封装。
 *
 * 全项目只有这一个地方直接 spawn 进程，好处是安全约束可以集中审计：
 * - 一律传 `args` 数组，绝不拼接命令行字符串（避免注入）。
 * - 一律 `shell: false`；需要 shell 语义的场景（bash 工具）是显式例外，
 *   并且必然经过用户权限裁决。
 * - 超时后走进程内 `child.kill()`；不在杀进程路径上再 spawn 解释器/任务工具，
 *   避免把动态 PID 拼进命令行参数形成选项注入面。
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
      // 只用进程内 API，不在超时/中止路径上再 spawn `taskkill`：把动态 PID
      // 拼进命令行参数本身就是选项注入面，且 taskkill 不支持 `--` 终止符。
      // 代价是 Windows 上只终止直接子进程（TerminateProcess），孙进程可能残留；
      // 整树强杀需要原生 Job Object，与项目"零原生编译"约束冲突，暂不引入。
      child.kill();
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
 * 子进程基础环境：白名单继承（列表在 `@vela/shared`，与 bash / MCP 共用）。
 *
 * 不继承全部父进程环境——Host 进程内可能持有内部令牌，让外部命令读到它们
 * 等于绕过权限系统。需要额外变量的调用方显式传入 `env`。
 */
export function buildBaseEnv(): NodeJS.ProcessEnv {
  const env = pickChildProcessEnv(process.env);
  // Git 在非交互环境下必须禁用分页与交互提示，否则会挂起等待输入。
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_PAGER = "cat";
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}

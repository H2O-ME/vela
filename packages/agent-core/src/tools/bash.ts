import { spawn } from "node:child_process";
import { pickChildProcessEnv } from "@vela/shared";
import type { AgentTool } from "../tool.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_OUTPUT_BYTES = 1_000_000;
const KILL_GRACE_MS = 2_000;

export interface BashExit {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  spawnError?: boolean;
}

/** 仅由已通过 execute-tool 审批的 Bash 调用提供执行函数，客户端没有启动命令的入口。 */
export interface BackgroundBashPort {
  start(input: {
    sessionId: string;
    toolCallId: string;
    title: string;
    run(signal: AbortSignal, append: (chunk: string) => void): Promise<BashExit>;
  }): string;
}

export function createBashTool(background?: BackgroundBashPort): AgentTool {
  return {
    name: "Bash",
    description: "Run a shell command in the workspace. Returns combined stdout and stderr. Requires user approval.",
    sideEffect: "execute",
    needsApproval: true,
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The command to execute" },
        timeout: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT_MS, description: "Optional timeout in milliseconds" },
        description: { type: "string", description: "Short active-voice description of what the command does" },
        ...(background ? {
          run_in_background: { type: "boolean", description: "Run in the background. Completion is reported separately. The same timeout applies." },
        } : {}),
      },
      required: ["command"],
      additionalProperties: false,
    },
    async invoke(args, context) {
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Tool arguments must be a JSON object");
      const { command, timeout, description, run_in_background } = args as Record<string, unknown>;
      if (typeof command !== "string" || !command.trim()) throw new Error("Missing required string field: command");
      const timeoutMs = typeof timeout === "number" && Number.isFinite(timeout) && timeout >= 1
        ? Math.min(Math.trunc(timeout), MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
      context.signal.throwIfAborted();
      const { sessionId, toolCallId, rootPath } = context;
      const run = (signal: AbortSignal, append: (chunk: string) => void) => executeCommand(command, rootPath, timeoutMs, signal, append);
      if (run_in_background === true) {
        if (!background) throw new Error("Background commands are unavailable in this session");
        const title = typeof description === "string" && description.trim() ? description.trim() : command;
        const workId = background.start({ sessionId, toolCallId, title: title.slice(0, 256), run });
        return { text: `Background command started (${workId}). You will be notified when it finishes.` };
      }
      let output = "";
      let truncated = false;
      const { exitCode, signal, timedOut } = await run(context.signal, (chunk) => {
        if (truncated) return;
        const remaining = MAX_OUTPUT_BYTES - output.length;
        truncated = chunk.length > remaining;
        output += chunk.slice(0, remaining);
      });
      const metadata = JSON.stringify({ exitCode, signal, timedOut, truncated });
      return { text: `${metadata}\n\n${output.trimEnd() || "(no output)"}`, isError: exitCode !== 0 || timedOut };
    },
  };
}

export const bashTool = createBashTool();

/** 前后台共用工作目录、环境白名单、输出解码、超时和停止路径。 */
function executeCommand(command: string, rootPath: string, timeout: number, signal: AbortSignal, append: (chunk: string) => void) {
  return new Promise<BashExit>((resolve) => {
    signal.throwIfAborted();
    const child = process.platform === "win32"
      // 照 Node `shell: true` 的 Windows 形态：cmd.exe /d /s /c "<command>"（verbatim）。
      ? spawn("cmd.exe", ["/d", "/s", "/c", `"${command}"`], {
          cwd: rootPath, windowsHide: true, windowsVerbatimArguments: true, env: pickChildProcessEnv(process.env),
        })
      : spawn("/bin/sh", ["-c", command], {
          cwd: rootPath, windowsHide: true, env: pickChildProcessEnv(process.env), detached: true,
        });
    child.stdout.setEncoding("utf8").on("data", append);
    child.stderr.setEncoding("utf8").on("data", append);
    let settled = false;
    let timedOut = false;
    let terminating = false;
    let force: ReturnType<typeof setTimeout> | undefined;
    const terminate = () => {
      if (terminating || settled || child.pid === undefined) return;
      terminating = true;
      if (process.platform === "win32") {
        // 只用进程内 API，不在超时/中止路径上再 spawn taskkill（与 services/process.ts 同约束）：
        // 把动态 PID 拼进命令行参数本身就是选项注入面，且 taskkill 不支持 `--` 终止符。
        // 代价是 Windows 上只终止直接子进程（TerminateProcess），孙进程可能残留；
        // 整树强杀需要原生 Job Object，与项目「零原生编译」约束冲突，暂不引入。
        child.kill();
        return;
      }
      const pid = child.pid;
      const stopGroup = (mode: NodeJS.Signals) => {
        try { process.kill(-pid, mode); } catch { child.kill(mode); }
      };
      stopGroup("SIGTERM");
      force = setTimeout(() => { if (!settled) stopGroup("SIGKILL"); }, KILL_GRACE_MS);
    };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeout);
    signal.addEventListener("abort", terminate, { once: true });
    const finish = (exitCode: number | null, exitSignal: NodeJS.Signals | null, spawnError = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(force);
      signal.removeEventListener("abort", terminate);
      resolve({ exitCode, signal: exitSignal, timedOut, spawnError });
    };
    child.once("error", (error) => { append(`\n${error.message}`); finish(1, null, true); });
    child.once("close", (code, exitSignal) => finish(code, exitSignal));
  });
}

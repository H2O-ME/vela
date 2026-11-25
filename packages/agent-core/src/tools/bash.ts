import { spawn } from "node:child_process";
import type { AgentTool } from "../tool.js";

/**
 * 内置工具：bash。
 *
 * 安全要点（对齐 ZCode `git/providers/gitCommandProvider.ts` 的做法）：
 * - 通过 shell 执行命令是**用户明确授权**的行为，因此该工具 sideEffect = "execute"，
 *   必然经过权限裁决，绝不会静默执行。
 * - 超时后先尝试正常终止，宽限期后再强杀整棵进程树（Windows 需 taskkill /T）。
 * - 输出在采集阶段就截断，避免一条 `yes` 把内存打满。
 * - 不接受任何来自其他工具的拼接命令；command 字段由模型直接产出、用户逐次确认。
 */

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_OUTPUT_BYTES = 1_000_000;
const KILL_GRACE_MS = 2_000;

export const bashTool: AgentTool = {
  name: "bash",
  description:
    "Run a shell command in the workspace. Returns combined stdout and stderr. Requires user approval.",
  sideEffect: "execute",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "The command to execute" },
      timeout: {
        type: "integer",
        minimum: 1,
        maximum: MAX_TIMEOUT_MS,
        description: "Optional timeout in milliseconds",
      },
      description: {
        type: "string",
        description: "Short active-voice description of what the command does",
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
  async invoke(args, context) {
    const input = parseArgs(args);
    const command = requireString(input, "command");
    const timeout = clampTimeout(input.timeout);

    return new Promise((resolve) => {
      const child = spawn(command, {
        cwd: context.rootPath,
        shell: true,
        windowsHide: true,
        env: buildEnv(),
      });

      let output = "";
      let truncated = false;
      let settled = false;
      let timedOut = false;

      const append = (chunk: string): void => {
        if (truncated) return;
        if (output.length + chunk.length > MAX_OUTPUT_BYTES) {
          output += chunk.slice(0, Math.max(0, MAX_OUTPUT_BYTES - output.length));
          truncated = true;
          return;
        }
        output += chunk;
      };

      child.stdout?.on("data", (data: Buffer) => append(data.toString("utf8")));
      child.stderr?.on("data", (data: Buffer) => append(data.toString("utf8")));

      const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        context.signal.removeEventListener("abort", onAbort);

        const sections: string[] = [];
        sections.push(JSON.stringify({ exitCode, signal, timedOut, truncated }));
        if (output.trim().length > 0) sections.push(output.trimEnd());
        else sections.push("(no output)");

        resolve({
          text: sections.join("\n\n"),
          isError: exitCode !== 0 || timedOut,
        });
      };

      const killTree = (): void => {
        if (child.pid === undefined) return;
        if (process.platform === "win32") {
          // Windows 下 child.kill() 只结束 shell 进程本身，孙进程会存活并继续占用端口/文件。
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
      }, timeout);

      const onAbort = (): void => killTree();
      context.signal.addEventListener("abort", onAbort, { once: true });

      child.on("error", (error) => {
        append("\n" + error.message);
        finish(1, null);
      });
      child.on("close", (code, signal) => finish(code, signal));
    });
  },
};

/**
 * 子进程环境：剔除可能干扰的注入变量，保留 PATH 等必要项。
 *
 * 不继承全部父进程环境的原因：Host 进程里可能存在仅内部使用的令牌类变量，
 * 让任意命令都能读到它们等于绕过权限系统。
 */
function buildEnv(): NodeJS.ProcessEnv {
  const allowed = ["PATH", "PATHEXT", "SystemRoot", "windir", "TEMP", "TMP", "HOME", "USERPROFILE", "COMSPEC", "SHELL"];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}function clampTimeout(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.trunc(value), MAX_TIMEOUT_MS);
}

function parseArgs(args: unknown): Record<string, unknown> {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object");
  }
  return args as Record<string, unknown>;
}

function requireString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error("Missing required string field: " + key);
  }
  return value;
}

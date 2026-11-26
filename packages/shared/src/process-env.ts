/**
 * 子进程环境变量白名单。
 *
 * 所有会 spawn 子进程的模块（bash 工具、MCP stdio、通用 runProcess）
 * 必须用这一份列表，不得各自维护：
 *
 * - 安全边界（AGENTS.md）：子进程**不继承**完整 `process.env`。Host 进程里
 *   可能持有内部令牌，让任意命令或外部 MCP 服务器读到等于绕过权限系统。
 * - 一致性：三份列表漂移过一次 —— bash 缺 APPDATA、MCP 缺 LANG、
 *   process 缺 ProgramFiles —— 症状是"同一个命令在工具里能跑、在 MCP 里
 *   找不到可执行文件"，极难排查。
 *
 * 只放路径与 locale 类变量；任何 `*_TOKEN` / `*_KEY` / `*_SECRET` 都不得加入。
 */
export const CHILD_PROCESS_ENV_ALLOWLIST = [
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
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramFiles",
  "ProgramFiles(x86)",
] as const;

/**
 * 按白名单从父进程环境挑出变量。
 *
 * 返回普通对象而不是 `NodeJS.ProcessEnv`：shared 不依赖 Node 类型，
 * 调用方按自己的类型声明接收。
 */
export function pickChildProcessEnv(
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CHILD_PROCESS_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

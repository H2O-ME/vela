import { isAbsolute, normalize, resolve, sep } from "node:path";

/**
 * 工具路径解析。
 *
 * 对齐 ZCode `apps/zcode-cli/packages/core/src/tool/path-policy.ts` 的
 * `resolveWorkspacePath`：绝对路径规范化后原样返回，相对路径基于会话工作目录
 * 解析，**不做工作区边界检查**。ZCode 的注释说明它刻意不硬拦工作区外路径，
 * 是为了让子代理能查看用户指定的兄弟仓库 / 外部文件。
 *
 * 修复依据（2026-12-02）：旧版 `resolveInsideWorkspace` 无条件把路径夹取到
 * 项目根内，越界抛 `PathOutsideWorkspaceError`。这与权限档位是两套独立机制：
 * Read 的 `needsApproval=false` 根本不进审批闸门，所以即使切到 yolo「完全访问」，
 * 读工作区外文件仍被这里拒绝，模型就把失败归因为"Read 工具限制在工作区内"，
 * 用户看到的是"选了完全访问却没生效"。Vela 既无 OS 沙箱，也无工作区外路径的
 * ask/deny 规则（ZCode 同样没有，靠权限系统与用户配置的 path 规则兜底），
 * 保留夹取只会制造"档位假象"。故按 ZCode 对齐，移除夹取；路径越界时由普通
 * IO 错误（`ENOENT` / `EACCES`）如实暴露，不再伪装成权限问题。
 *
 * 与 ZCode 的一处保留差异：Vela 的 `ToolContext` 只有 `rootPath`，没有 ZCode 的
 * `workingDirectory`（Bash `cd` 会改变它）概念，相对路径仍基于 `rootPath` 解析，
 * 避免相对路径含义随 shell 状态漂移。
 */

export interface ResolveOptions {
  rootPath: string;
  inputPath: string;
  /** 仅 write 允许目标文件不存在；read 仍需文件存在（由调用方 stat 决定）。 */
  allowCreate?: boolean;
}

export function resolveWorkspacePath(options: ResolveOptions): string {
  const root = normalize(resolve(options.rootPath));
  const requested = options.inputPath.trim();

  if (requested.length === 0) {
    throw new Error("Path must not be empty");
  }

  return isAbsolute(requested)
    ? normalize(requested)
    : normalize(resolve(root, requested));
}

/**
 * 判断 target 是否位于 root 之内。
 *
 * 逐段比较而不是字符串 startsWith：`C:\work\app-evil` 以 `C:\work\app` 开头，
 * 但并不是它的子路径。直接用前缀判断会漏掉这类越界。
 *
 * 注意：这里只用于展示路径的回退判断，**不再参与访问授权**（见文件头注释）。
 */
export function isInside(root: string, target: string): boolean {
  const normalizedRoot = normalize(root);
  const normalizedTarget = normalize(target);

  if (normalizedTarget === normalizedRoot) return true;

  const withSeparator = normalizedRoot.endsWith(sep)
    ? normalizedRoot
    : normalizedRoot.concat(sep);
  return normalizedTarget.startsWith(withSeparator);
}

/** 展示用的相对路径；不在 root 内时回退为绝对路径，避免产生 `..\..\` 这类难读输出。 */
export function toDisplayPath(root: string, absolutePath: string): string {
  const rootNormalized = normalize(root);
  const target = normalize(absolutePath);
  if (!isInside(rootNormalized, target)) return target;
  if (target === rootNormalized) return ".";
  // 对齐 ZCode `glob.ts` / `grep.ts` 的 `toDisplayPath`：相对路径统一用 `/`。
  // 模型看到的路径不应随宿主平台变化，否则同一条 Grep 结果在 Windows 上
  // 是 `src\a.ts`、在 macOS 上是 `src/a.ts`，跨平台会话无法复用。
  return target
    .slice(rootNormalized.length + 1)
    .split(sep)
    .join("/");
}

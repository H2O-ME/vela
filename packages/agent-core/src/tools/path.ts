import { isAbsolute, normalize, resolve, sep } from "node:path";

/**
 * 工具路径解析。
 *
 * 对齐 ZCode `apps/zcode-cli/packages/core/src/tool/path-policy.ts`：
 * 相对路径按会话工作目录解析，绝对路径直接规范化。
 *
 * 与 ZCode 的一处刻意差异：ZCode 当前版本**不**硬性阻止工作区外路径
 * （其注释说明是为了让子代理能查看用户指定的兄弟仓库）。Vela 现阶段只有
 * 单工作区的桌面场景，没有这个需求；因此这里默认强制限制在根目录内，
 * 越界直接报错。等真正需要跨目录访问时，应该像 ZCode 那样由权限适配器
 * 提供显式的 allow 规则，而不是在这里放宽默认值。
 */

export class PathOutsideWorkspaceError extends Error {
  constructor() {
    super("Path resolves outside the workspace root");
    this.name = "PathOutsideWorkspaceError";
  }
}

export interface ResolveOptions {
  rootPath: string;
  inputPath: string;
  /** 仅 write 允许目标文件不存在；read 仍需文件存在（由调用方 stat 决定）。 */
  allowCreate?: boolean;
}

export function resolveInsideWorkspace(options: ResolveOptions): string {
  const root = normalize(resolve(options.rootPath));
  const requested = options.inputPath.trim();

  if (requested.length === 0) {
    throw new Error("Path must not be empty");
  }

  const absolute = isAbsolute(requested)
    ? normalize(requested)
    : normalize(resolve(root, requested));

  if (!isInside(root, absolute)) {
    throw new PathOutsideWorkspaceError();
  }

  return absolute;
}

/**
 * 判断 target 是否位于 root 之内。
 *
 * 逐段比较而不是字符串 startsWith：`C:\work\app-evil` 以 `C:\work\app` 开头，
 * 但并不是它的子路径。直接用前缀判断会漏掉这类越界。
 */
export function isInside(root: string, target: string): boolean {
  const normalizedRoot = normalize(root);
  const normalizedTarget = normalize(target);

  if (normalizedTarget === normalizedRoot) return true;

  const withSeparator = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot.concat(sep);
  return normalizedTarget.startsWith(withSeparator);
}

/** 展示用的相对路径；越界时回退为绝对路径，避免产生 `..\..\` 这类难读输出。 */
export function toDisplayPath(root: string, absolutePath: string): string {
  const rootNormalized = normalize(root);
  const target = normalize(absolutePath);
  if (!isInside(rootNormalized, target)) return target;
  if (target === rootNormalized) return ".";
  // 对齐 ZCode `glob.ts` / `grep.ts` 的 `toDisplayPath`：相对路径统一用 `/`。
  // 模型看到的路径不应随宿主平台变化，否则同一条 Grep 结果在 Windows 上
  // 是 `src\a.ts`、在 macOS 上是 `src/a.ts`，跨平台会话无法复用。
  return target.slice(rootNormalized.length + 1).split(sep).join("/");
}

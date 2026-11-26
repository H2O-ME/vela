import type { FileEntryType } from "@vela/shared";

/**
 * 文件树模型。
 *
 * 移植 ZCode `packages/ui/src/workspace-file-tree/model.ts` 的树部分：
 * 节点只存"相对 workspace 根"的路径，展开/加载状态按目录路径归并，
 * 单子目录链在渲染时合并成一行（VS Code / ZCode 的 compact folders 行为）。
 *
 * 路径统一用 `/`，根目录自身是空字符串 `""`。
 * 这样文件树不需要知道 Windows 分隔符，服务端负责把相对路径解析到真实磁盘。
 */

export interface WorkspaceFileTreeNode {
  relativePath: string;
  name: string;
  type: FileEntryType;
  depth: number;
  isSymbolicLink?: boolean;
}

export interface WorkspaceFileTreeRow extends WorkspaceFileTreeNode {
  expanded: boolean;
  loaded: boolean;
  loading: boolean;
  error: Error | null;
  /** 被合并掉的中间目录路径（含自身），用于折叠时一次收起整条链。 */
  compactedPaths?: string[];
}

export function normalizeWorkspaceRelativePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

export function areWorkspaceRelativePathsEqual(left: string, right: string): boolean {
  return normalizeWorkspaceRelativePath(left) === normalizeWorkspaceRelativePath(right);
}

/**
 * `parent` 是根（`""`）时任何路径都在其内；否则要求严格前缀 + 分隔符，
 * 避免 `src2` 被误判成 `src` 的子路径。
 */
export function isWorkspaceRelativePathInside(parent: string, child: string): boolean {
  const normalizedParent = normalizeWorkspaceRelativePath(parent);
  const normalizedChild = normalizeWorkspaceRelativePath(child);
  if (normalizedParent === "") return true;
  return (
    normalizedChild === normalizedParent || normalizedChild.startsWith(`${normalizedParent}/`)
  );
}

/** 目录子项的物理深度：根目录的子项为 0，`src` 的子项为 1。 */
export function getWorkspaceDirectoryChildDepth(directoryPath: string): number {
  const normalized = normalizeWorkspaceRelativePath(directoryPath);
  return normalized === "" ? 0 : normalized.split("/").filter(Boolean).length;
}

export function getWorkspaceParentDirectory(directoryPath: string): string | null {
  const normalized = normalizeWorkspaceRelativePath(directoryPath);
  if (normalized === "") return null;
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length <= 1) return "";
  return segments.slice(0, -1).join("/");
}

/** 软链接目录可以手动展开，但不能参与单子目录链自动合并（可能成环）。 */
function isAutoFlattenableDirectory(
  node: Pick<WorkspaceFileTreeNode, "type" | "isSymbolicLink"> | undefined,
): node is WorkspaceFileTreeNode {
  return node?.type === "directory" && node.isSymbolicLink !== true;
}

export function flattenWorkspaceFileTreeRows(params: {
  childrenByDirectory: Map<string, WorkspaceFileTreeNode[]>;
  expandedPaths: Set<string>;
  loadedDirectoryPaths: Set<string>;
  loadingDirectoryPaths: Set<string>;
  errorByDirectory: Map<string, Error>;
  flattenEmptyDirectories?: boolean;
}): WorkspaceFileTreeRow[] {
  const rows: WorkspaceFileTreeRow[] = [];

  function compactDirectoryNode(node: WorkspaceFileTreeNode): {
    node: WorkspaceFileTreeNode;
    compactedPaths?: string[];
    childDepthOffset: number;
  } {
    if (!params.flattenEmptyDirectories || !isAutoFlattenableDirectory(node)) {
      return { node, childDepthOffset: 0 };
    }

    const compactedNodes = [node];
    let currentNode = node;

    while (
      params.loadedDirectoryPaths.has(currentNode.relativePath) &&
      !params.loadingDirectoryPaths.has(currentNode.relativePath) &&
      !params.errorByDirectory.has(currentNode.relativePath)
    ) {
      const children = params.childrenByDirectory.get(currentNode.relativePath) ?? [];
      if (children.length !== 1 || !isAutoFlattenableDirectory(children[0])) break;
      currentNode = children[0];
      compactedNodes.push(currentNode);
    }

    if (compactedNodes.length === 1) {
      return { node, childDepthOffset: 0 };
    }

    return {
      node: {
        ...currentNode,
        depth: node.depth,
        name: compactedNodes.map((compactedNode) => compactedNode.name).join("/"),
      },
      compactedPaths: compactedNodes.map((compactedNode) => compactedNode.relativePath),
      // 每段链只累计自身省略的目录数，后代仍比父行深一级。
      childDepthOffset: compactedNodes.length - 1,
    };
  }

  function visit(directoryPath: string, depthOffset = 0): void {
    const children = params.childrenByDirectory.get(directoryPath) ?? [];
    for (const child of children) {
      const compacted = compactDirectoryNode({
        ...child,
        depth: child.depth - depthOffset,
      });
      const representedPaths = compacted.compactedPaths ?? [compacted.node.relativePath];
      const expanded = representedPaths.some((path) => params.expandedPaths.has(path));
      rows.push({
        ...compacted.node,
        expanded,
        loaded: params.loadedDirectoryPaths.has(compacted.node.relativePath),
        loading: params.loadingDirectoryPaths.has(compacted.node.relativePath),
        error: params.errorByDirectory.get(compacted.node.relativePath) ?? null,
        ...(compacted.compactedPaths ? { compactedPaths: compacted.compactedPaths } : {}),
      });

      if (compacted.node.type === "directory" && expanded) {
        visit(compacted.node.relativePath, depthOffset + compacted.childDepthOffset);
      }
    }
  }

  visit("", 0);
  return rows;
}

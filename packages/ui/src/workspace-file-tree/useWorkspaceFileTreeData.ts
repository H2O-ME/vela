import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useVelaServices } from "../store/StoreProvider.js";
import {
  buildWorkspaceGitStatusIndex,
  type WorkspaceGitStatusIndex,
} from "../lib/gitStatus.js";
import {
  flattenWorkspaceFileTreeRows,
  getWorkspaceDirectoryChildDepth,
  type WorkspaceFileTreeNode,
  type WorkspaceFileTreeRow,
} from "./model.js";

/**
 * 文件树数据 hook。
 *
 * 移植 ZCode `useWorkspaceFileTreeData.ts` 的核心机制，按 Vela 当前能力裁剪：
 * - **只按需读目录**：一次 `readdir` 只读一层，展开才请求下一层；
 * - **目录级请求序号 + workspace generation**：刷新与展开并发时，旧响应晚到
 *   不能覆盖新树；
 * - **单子目录链预加载**：目录仅有一个子目录时静默读下一层，由渲染层合并成
 *   `src/main` 这样的一行（VS Code / ZCode 的 compact folders）。
 *
 * 尚未移植：Git 状态、文件 watcher、workspace 级搜索索引。这些依赖服务端
 * 能力（git status 已有但本轮先不做树内着色；watcher 与索引服务尚未实现），
 * 已在 AGENTS.md 的偏离清单中记录。
 */

type DirectoryLoadResult = "loaded" | "stale" | "failed";

const REFRESH_CONCURRENCY = 3;

export function useWorkspaceFileTreeData({ rootPath }: { rootPath: string }): {
  rows: WorkspaceFileTreeRow[];
  expandedPaths: Set<string>;
  setExpandedPaths: Dispatch<SetStateAction<Set<string>>>;
  loadedDirectoryPaths: Set<string>;
  loadingDirectoryPaths: Set<string>;
  errorByDirectory: Map<string, Error>;
  refreshing: boolean;
  loadDirectory: (
    relativePath: string,
    childDepth: number,
    options?: { force?: boolean; silent?: boolean; generation?: number },
  ) => Promise<DirectoryLoadResult>;
  refreshLoadedDirectories(): Promise<void>;
  /** Git 状态装饰：文件路径 → 状态；目录路径 → 后代状态（按优先级去重）。 */
  gitStatus: WorkspaceGitStatusIndex;
} {
  const { fileService, gitService } = useVelaServices();
  const generationRef = useRef(0);
  const loadedDirectoryPathsRef = useRef<Set<string>>(new Set());
  const loadingDirectoryPathsRef = useRef<Set<string>>(new Set());
  const directoryRequestVersionRef = useRef<Map<string, number>>(new Map());
  const refreshingRef = useRef(false);

  const [childrenByDirectory, setChildrenByDirectory] = useState<
    Map<string, WorkspaceFileTreeNode[]>
  >(new Map());
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [loadedDirectoryPaths, setLoadedDirectoryPaths] = useState<Set<string>>(
    new Set(),
  );
  const [loadingDirectoryPaths, setLoadingDirectoryPaths] = useState<
    Set<string>
  >(new Set());
  const [errorByDirectory, setErrorByDirectory] = useState<Map<string, Error>>(
    new Map(),
  );
  const [refreshing, setRefreshing] = useState(false);

  const setDirectoryLoading = useCallback(
    (relativePath: string, loading: boolean) => {
      const next = new Set(loadingDirectoryPathsRef.current);
      if (loading) next.add(relativePath);
      else next.delete(relativePath);
      loadingDirectoryPathsRef.current = next;
      setLoadingDirectoryPaths(next);
    },
    [],
  );

  const setDirectoryLoaded = useCallback(
    (relativePath: string, loaded: boolean) => {
      const next = new Set(loadedDirectoryPathsRef.current);
      if (loaded) next.add(relativePath);
      else next.delete(relativePath);
      loadedDirectoryPathsRef.current = next;
      setLoadedDirectoryPaths(next);
    },
    [],
  );

  const loadDirectory = useCallback(
    async (
      relativePath: string,
      childDepth: number,
      options?: { force?: boolean; silent?: boolean; generation?: number },
    ): Promise<DirectoryLoadResult> => {
      const force = options?.force ?? false;
      const silent = options?.silent ?? false;
      const generation = options?.generation ?? generationRef.current;
      if (generationRef.current !== generation) return "stale";
      if (
        !force &&
        (loadingDirectoryPathsRef.current.has(relativePath) ||
          loadedDirectoryPathsRef.current.has(relativePath))
      ) {
        return "loaded";
      }

      // 同一目录的旧请求晚返回时不能覆盖新结果：目录级序号是最小可判定的版本。
      const requestVersion =
        (directoryRequestVersionRef.current.get(relativePath) ?? 0) + 1;
      directoryRequestVersionRef.current.set(relativePath, requestVersion);
      const isCurrentRequest = (): boolean =>
        generationRef.current === generation &&
        directoryRequestVersionRef.current.get(relativePath) === requestVersion;

      if (!silent) setDirectoryLoading(relativePath, true);
      setErrorByDirectory((current) => {
        if (!current.has(relativePath)) return current;
        const next = new Map(current);
        next.delete(relativePath);
        return next;
      });

      try {
        const entries = await fileService.readdir({
          rootPath,
          relativePath,
          includeHidden: true,
        });
        if (!isCurrentRequest()) return "stale";

        setChildrenByDirectory((current) => {
          const next = new Map(current);
          next.set(
            relativePath,
            entries.map((entry) => ({
              relativePath: entry.relativePath,
              name: entry.name,
              type: entry.type,
              isSymbolicLink: entry.isSymbolicLink,
              depth: childDepth,
            })),
          );
          return next;
        });
        setDirectoryLoaded(relativePath, true);

        const onlyChild = entries.length === 1 ? entries[0] : undefined;
        if (
          onlyChild &&
          onlyChild.type === "directory" &&
          onlyChild.isSymbolicLink !== true
        ) {
          // 预加载单子目录链，让渲染层的 compact folders 一行能立即展开；
          // 软链接目录不参与，避免 self/parent link 无限递归。
          void loadDirectory(onlyChild.relativePath, childDepth + 1, {
            silent: true,
            generation,
          });
        }
        return "loaded";
      } catch (error) {
        if (!isCurrentRequest()) return "stale";
        const nextError =
          error instanceof Error ? error : new Error(String(error));
        setErrorByDirectory((current) => {
          const next = new Map(current);
          next.set(relativePath, nextError);
          return next;
        });
        return "failed";
      } finally {
        if (isCurrentRequest()) setDirectoryLoading(relativePath, false);
      }
    },
    [fileService, rootPath, setDirectoryLoaded, setDirectoryLoading],
  );

  const refreshLoadedDirectories = useCallback(async (): Promise<void> => {
    if (refreshingRef.current) return;
    const generation = generationRef.current;
    refreshingRef.current = true;
    setRefreshing(true);

    // 刷新所有已加载/已展开目录：只重读根目录会让 AI 在子目录里的改动继续显示旧缓存。
    // 不做全仓递归扫描，成本只与用户实际展开过的目录数成正比。
    const queue = [
      ...new Set(["", ...loadedDirectoryPathsRef.current, ...expandedPaths]),
    ];
    const worker = async (): Promise<void> => {
      while (queue.length > 0 && generationRef.current === generation) {
        const path = queue.shift();
        if (path === undefined) return;
        await loadDirectory(path, getWorkspaceDirectoryChildDepth(path), {
          force: true,
          silent: true,
          generation,
        });
      }
    };

    try {
      await Promise.all(
        Array.from(
          { length: Math.min(REFRESH_CONCURRENCY, queue.length) },
          worker,
        ),
      );
    } finally {
      if (generationRef.current === generation) {
        refreshingRef.current = false;
        setRefreshing(false);
      }
    }
  }, [expandedPaths, loadDirectory]);

  useEffect(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    loadedDirectoryPathsRef.current = new Set();
    loadingDirectoryPathsRef.current = new Set();
    directoryRequestVersionRef.current = new Map();
    refreshingRef.current = false;

    setChildrenByDirectory(new Map());
    setExpandedPaths(new Set());
    setLoadedDirectoryPaths(new Set());
    setLoadingDirectoryPaths(new Set());
    setErrorByDirectory(new Map());
    setRefreshing(false);

    void loadDirectory("", 0, { force: true, generation });

    return () => {
      // 卸载或切换 workspace 后，旧请求返回也不能再写新状态。
      generationRef.current += 1;
    };
  }, [loadDirectory, rootPath]);

  // Git 状态装饰：文件树打开时取一次，watcher 事件后重取（Host 已做 250ms 合并）。
  const [gitStatus, setGitStatus] = useState<WorkspaceGitStatusIndex>(() => ({
    fileStatus: new Map(),
    directoryStatuses: new Map(),
  }));
  const refreshGitStatus = useCallback(async (): Promise<void> => {
    try {
      const result = await gitService.status({ rootPath });
      setGitStatus(
        result.isRepository
          ? buildWorkspaceGitStatusIndex(result.files)
          : {
              fileStatus: new Map(),
              directoryStatuses: new Map(),
            },
      );
    } catch {
      // 非 git 仓库 / git 不可用：保持空装饰，不影响文件树本身。
    }
  }, [gitService, rootPath]);

  useEffect(() => {
    void refreshGitStatus();
  }, [refreshGitStatus]);

  // 文件 watcher（ZCode `WorkspaceFileTree` 的 fs.watch）：只在文件树挂载时订阅，
  // 事件只表示"这些路径变了"，全部已展开/已加载目录按现有并发上限重读。
  useEffect(() => {
    const subscription = fileService.onDynamicFileTreeChanged({ rootPath })(
      () => {
        void refreshLoadedDirectories();
        void refreshGitStatus();
      },
    );
    return () => subscription.dispose();
  }, [fileService, refreshGitStatus, refreshLoadedDirectories, rootPath]);

  const rows = useMemo(
    () =>
      flattenWorkspaceFileTreeRows({
        childrenByDirectory,
        expandedPaths,
        loadedDirectoryPaths,
        loadingDirectoryPaths,
        errorByDirectory,
        flattenEmptyDirectories: true,
      }),
    [
      childrenByDirectory,
      errorByDirectory,
      expandedPaths,
      loadedDirectoryPaths,
      loadingDirectoryPaths,
    ],
  );

  return {
    rows,
    expandedPaths,
    setExpandedPaths,
    loadedDirectoryPaths,
    loadingDirectoryPaths,
    errorByDirectory,
    refreshing,
    loadDirectory,
    refreshLoadedDirectories,
    gitStatus,
  };
}

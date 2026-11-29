import { useEffect, useRef, useState } from "react";
import { WORKSPACE_FILE_SEARCH_DISPLAY_CAP } from "@vela/shared";
import { useVelaServices } from "../store/StoreProvider.js";

/**
 * workspace 文件搜索（composer `@` 引用的数据源）。
 *
 * 为什么从「本地拿全量索引再过滤」改成「服务端按 query 搜索」：
 *
 * 旧实现调 `listWorkspaceFiles`——它是"取前 N 个文件就停"的快照（默认
 * 4000 条，达到上限立刻中断遍历）。大仓库里靠后的目录根本不在结果里，
 * 客户端再怎么模糊过滤也找不到那些文件，用户看到的就是"@ 选不到想要的
 * 文件"。ZCode 的做法是在服务端建全量索引并搜索
 * （`fileService.searchWorkspaceFiles`），客户端只负责展示。
 *
 * 条数语义照 ZCode `fileMentionProvider`：
 * - 空 query = 打开面板时的预览，只取 10 条（`MENTION_FILES_ONLY_DEFAULT_PREVIEW_LIMIT`）；
 * - 有 query = 搜索结果，取到显示上限（`WORKSPACE_FILE_SEARCH_DISPLAY_CAP`）。
 *
 * 请求策略：
 * - 面板没打开时不发请求；
 * - query 变化时防抖再发（ZCode 用 `useDeferredValue`，等价效果）；
 * - 用递增序号丢弃过期响应（RPC 没有 AbortSignal）；
 * - 刷新期间保留上一份结果，只置 `loading`——ZCode 的 `isRevalidation`
 *   同款，否则列表高度塌缩会把用户滚动位置带回顶部。
 */

export interface WorkspaceFileSearchState {
  files: readonly string[];
  /** 索引本身没覆盖全部文件（超过服务端上限）。 */
  truncated: boolean;
  loading: boolean;
  error: string | null;
}

/** 空 query 时的预览条数（ZCode `MENTION_FILES_ONLY_DEFAULT_PREVIEW_LIMIT`）。 */
export const FILE_MENTION_PREVIEW_LIMIT = 10;

/** 防抖窗口：与 ZCode `useDeferredValue` 的体感同量级。 */
const SEARCH_DEBOUNCE_MS = 150;

const EMPTY_STATE: WorkspaceFileSearchState = {
  files: [],
  truncated: false,
  loading: false,
  error: null,
};

export function useWorkspaceFileSearch(
  rootPath: string | null,
  query: string,
  enabled: boolean,
): WorkspaceFileSearchState {
  const { fileService } = useVelaServices();
  const [state, setState] = useState<WorkspaceFileSearchState>(EMPTY_STATE);
  // 请求序号：迟到的旧响应不能覆盖新结果。
  const requestSeqRef = useRef(0);

  const normalizedQuery = query.trim();
  const limit =
    normalizedQuery.length === 0
      ? FILE_MENTION_PREVIEW_LIMIT
      : WORKSPACE_FILE_SEARCH_DISPLAY_CAP;

  useEffect(() => {
    if (!rootPath || !enabled) {
      requestSeqRef.current += 1;
      setState(EMPTY_STATE);
      return;
    }

    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    // 保留旧结果（同 ZCode revalidate）：查询/列表刷新不应让滚动位置跳回。
    setState((current) => ({ ...current, loading: true, error: null }));

    const timer = setTimeout(() => {
      void fileService
        .searchWorkspaceFiles({ rootPath, query: normalizedQuery, limit })
        .then((result) => {
          if (requestSeqRef.current !== seq) return;
          setState({
            files: result.files,
            truncated: result.truncated,
            loading: false,
            error: null,
          });
        })
        .catch((error: unknown) => {
          if (requestSeqRef.current !== seq) return;
          setState({
            files: [],
            truncated: false,
            loading: false,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [enabled, fileService, limit, normalizedQuery, rootPath]);

  return state;
}

import { useEffect, useState } from "react";
import type { WorkspaceFileList } from "@vela/shared";
import { useVelaServices } from "../store/StoreProvider.js";

/**
 * workspace 文件索引（composer @ 文件引用的数据源）。
 *
 * 与文件树一样直接读服务（只读查询、不进全局 store）；按 rootPath 做
 * 模块级缓存 + 单飞：面板每次打开都会用到，不能每次重发 RPC；同一项目的
 * 并发请求合并成一次。索引不随文件系统变化自动刷新——文件引用是"最近一次
 * 建立索引时的快照"，与 ZCode 的短 TTL 缓存语义一致（更长 TTL）。
 */

const cache = new Map<string, WorkspaceFileList>();
const inflight = new Map<string, Promise<WorkspaceFileList>>();

function loadWorkspaceFiles(
  rootPath: string,
  fileService: { listWorkspaceFiles(input: { rootPath: string }): Promise<WorkspaceFileList> },
): Promise<WorkspaceFileList> {
  const cached = cache.get(rootPath);
  if (cached) return Promise.resolve(cached);

  const existing = inflight.get(rootPath);
  if (existing) return existing;

  const request = fileService
    .listWorkspaceFiles({ rootPath })
    .then((result) => {
      cache.set(rootPath, result);
      return result;
    })
    .finally(() => {
      inflight.delete(rootPath);
    });
  inflight.set(rootPath, request);
  return request;
}

export interface WorkspaceFileIndexState {
  files: readonly string[];
  truncated: boolean;
  loading: boolean;
  error: string | null;
}

export function useWorkspaceFileIndex(rootPath: string | null): WorkspaceFileIndexState {
  const { fileService } = useVelaServices();
  const [state, setState] = useState<WorkspaceFileIndexState>(() => {
    const cached = rootPath ? cache.get(rootPath) : undefined;
    return cached
      ? { files: cached.files, truncated: cached.truncated, loading: false, error: null }
      : { files: [], truncated: false, loading: rootPath !== null, error: null };
  });

  useEffect(() => {
    if (!rootPath) {
      setState({ files: [], truncated: false, loading: false, error: null });
      return;
    }

    const cached = cache.get(rootPath);
    if (cached) {
      setState({ files: cached.files, truncated: cached.truncated, loading: false, error: null });
      return;
    }

    let cancelled = false;
    setState({ files: [], truncated: false, loading: true, error: null });
    void loadWorkspaceFiles(rootPath, fileService)
      .then((result) => {
        if (cancelled) return;
        setState({ files: result.files, truncated: result.truncated, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({
          files: [],
          truncated: false,
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [fileService, rootPath]);

  return state;
}

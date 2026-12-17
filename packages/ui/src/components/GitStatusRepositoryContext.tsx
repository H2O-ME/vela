import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { GitChangesResult } from "@vela/shared";
import { useVelaServices, useVelaStore } from "../store/StoreProvider.js";

interface RepositoryState {
  rootPath: string;
  result?: GitChangesResult;
  error?: string;
}

const GitStatusRepositoryContext = createContext<{
  result?: GitChangesResult;
  error?: string;
  refresh(): void;
} | null>(null);

export function useGitChanges() {
  return useContext(GitStatusRepositoryContext)!;
}

/** 共享文件事件。一次只查一份 Git 状态，连续写入期间只补最后一次刷新。 */
export function GitStatusRepositoryProvider({ rootPath, children }: { rootPath: string | null; children: ReactNode }) {
  const { fileService, gitService } = useVelaServices();
  const running = useVelaStore((state) => state.control.phase === "running");
  const [state, setState] = useState<RepositoryState>();
  const request = useRef<(() => void) | null>(null);
  const refresh = useCallback(() => request.current?.(), []);
  useEffect(() => {
    if (!rootPath) return;
    let disposed = false;
    let querying = false;
    let dirty = false;
    const load = async () => {
      if (disposed) return;
      if (querying) { dirty = true; return; }
      querying = true;
      try {
        const result = await gitService.getChanges({ rootPath });
        if (!disposed) setState({ rootPath, result });
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : String(cause);
        if (!disposed) setState((previous) => ({ rootPath, result: previous?.rootPath === rootPath ? previous.result : undefined, error }));
      } finally {
        querying = false;
        if (dirty && !disposed) {
          dirty = false;
          void load();
        }
      }
    };
    request.current = () => void load();
    const watcher = fileService.onDynamicFileTreeChanged({ rootPath })(refresh);
    window.addEventListener("focus", refresh);
    refresh();
    return () => {
      disposed = true;
      request.current = null;
      watcher.dispose();
      window.removeEventListener("focus", refresh);
    };
  }, [fileService, gitService, refresh, rootPath]);
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) refresh();
    wasRunning.current = running;
  }, [running, refresh]);
  const value = useMemo(() => ({ ...(state?.rootPath === rootPath ? state : {}), refresh }), [state, rootPath, refresh]);
  return <GitStatusRepositoryContext.Provider value={value}>{children}</GitStatusRepositoryContext.Provider>;
}

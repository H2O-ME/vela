import { watch, type FSWatcher } from "node:fs";
import { sep } from "node:path";
import type {
  FileEntry,
  FileImageSlice,
  FileMediaPreview,
  FileTextSlice,
  FileTreeChange,
  WorkspaceFileList,
  WorkspaceFileSearchResult,
} from "@vela/shared";
import { Emitter, type Event } from "@vela/rpc";
import type { IFileService } from "#src/file/contract.js";
import type { FileSystemService } from "#src/filesystem-service.js";

/**
 * FileService 实现。
 *
 * 薄封装：把契约参数转发给文件系统领域服务，不做编排。
 * 文件树 watcher 是唯一的宿主状态：按 root 懒启动、事件合并后推送。
 */
export class FileService implements IFileService {
  private readonly treeChanges = new Emitter<FileTreeChange>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly subscriberCounts = new Map<string, number>();
  private readonly pendingPaths = new Map<string, Set<string>>();
  private readonly flushTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  constructor(private readonly files: FileSystemService) {}

  readdir(input: {
    rootPath: string;
    relativePath: string;
    includeHidden?: boolean;
  }): Promise<FileEntry[]> {
    return this.files.readdir(input);
  }

  readTextFile(input: {
    rootPath: string;
    relativePath: string;
    offset?: number;
    length?: number;
  }): Promise<FileTextSlice> {
    return this.files.readTextFile(input);
  }

  readImagePreview(input: {
    rootPath: string;
    relativePath: string;
  }): Promise<FileImageSlice> {
    return this.files.readImagePreview(input);
  }

  readMediaPreview(input: {
    rootPath: string;
    relativePath: string;
    maxBytes?: number;
  }): Promise<FileMediaPreview> {
    return this.files.readMediaPreview(input);
  }

  listWorkspaceFiles(input: {
    rootPath: string;
    limit?: number;
  }): Promise<WorkspaceFileList> {
    return this.files.listWorkspaceFiles(input);
  }

  searchWorkspaceFiles(input: {
    rootPath: string;
    query: string;
    limit?: number;
    refresh?: boolean;
  }): Promise<WorkspaceFileSearchResult> {
    return this.files.searchWorkspaceFiles(input);
  }

  onDynamicFileTreeChanged(params: {
    rootPath: string;
  }): Event<FileTreeChange> {
    const { rootPath } = params;
    return (listener) => {
      this.subscriberCounts.set(rootPath, (this.subscriberCounts.get(rootPath) ?? 0) + 1);
      this.ensureWatcher(rootPath);
      const subscription = this.treeChanges.event((change) => {
        if (change.rootPath === rootPath) listener(change);
      });
      let disposed = false;
      return {
        dispose: () => {
          if (disposed) return;
          disposed = true;
          subscription.dispose();
          const remaining = (this.subscriberCounts.get(rootPath) ?? 1) - 1;
          if (remaining > 0) this.subscriberCounts.set(rootPath, remaining);
          else {
            this.subscriberCounts.delete(rootPath);
            this.releaseWatcher(rootPath);
          }
        },
      };
    };
  }

  /** 释放所有 watcher（Host dispose / 测试收尾）；应用退出时由进程回收兜底。 */
  dispose(): void {
    for (const timer of this.flushTimers.values()) clearTimeout(timer);
    this.flushTimers.clear();
    this.pendingPaths.clear();
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    this.subscriberCounts.clear();
    this.treeChanges.dispose();
  }

  private ensureWatcher(rootPath: string): void {
    if (this.watchers.has(rootPath)) return;
    let watcher: FSWatcher;
    try {
      // recursive 在 Windows/macOS/Linux（Node 20+）都可用；只监听这一层目录树。
      watcher = watch(rootPath, { recursive: true });
    } catch {
      // 路径不存在或无权限：不抛给 RPC，文件树仍可手动刷新。
      return;
    }

    const flush = (): void => {
      this.flushTimers.delete(rootPath);
      const paths = [...(this.pendingPaths.get(rootPath) ?? [])];
      this.pendingPaths.delete(rootPath);
      if (paths.length > 0) this.treeChanges.fire({ rootPath, paths });
    };

    watcher.on("change", (_event, filename) => {
      if (!filename || this.watchers.get(rootPath) !== watcher) return;
      const relative = String(filename).split(sep).join("/");
      // .git 内部对象频繁变动，刷新文件树也不会显示它们。
      if (relative === ".git" || relative.startsWith(".git/")) return;
      let pending = this.pendingPaths.get(rootPath);
      if (!pending) {
        pending = new Set();
        this.pendingPaths.set(rootPath, pending);
      }
      pending.add(relative);
      // 250ms 合并窗口：一次保存/一批工具写入只触发一次刷新。
      const existing = this.flushTimers.get(rootPath);
      if (existing) clearTimeout(existing);
      this.flushTimers.set(rootPath, setTimeout(flush, 250));
    });

    watcher.on("error", () => {
      if (this.watchers.get(rootPath) === watcher) this.releaseWatcher(rootPath);
    });
    watcher.on("close", () => {
      if (this.watchers.get(rootPath) === watcher) this.releaseWatcher(rootPath);
    });
    this.watchers.set(rootPath, watcher);
  }

  private releaseWatcher(rootPath: string): void {
    const watcher = this.watchers.get(rootPath);
    this.watchers.delete(rootPath);
    watcher?.close();
    this.pendingPaths.delete(rootPath);
    clearTimeout(this.flushTimers.get(rootPath));
    this.flushTimers.delete(rootPath);
  }
}

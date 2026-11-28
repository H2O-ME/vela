import type { FileEntry, FileTextSlice, WorkspaceFileList } from "@vela/shared";
import type { IFileService } from "#src/file/contract.js";
import type { FileSystemService } from "#src/filesystem-service.js";

/**
 * FileService 实现。
 *
 * 薄封装：把契约参数转发给文件系统领域服务，不做编排。
 * 与 ZCode 的 `file/file.ts` 一样保持无状态。
 */
export class FileService implements IFileService {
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

  listWorkspaceFiles(input: {
    rootPath: string;
    limit?: number;
  }): Promise<WorkspaceFileList> {
    return this.files.listWorkspaceFiles(input);
  }
}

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

  listDirectory(input: { rootPath: string; relativePath: string; depth: number }) {
    return this.files.listDirectory(input);
  }

  readText(input: { rootPath: string; relativePath: string }) {
    return this.files.readText(input);
  }
}

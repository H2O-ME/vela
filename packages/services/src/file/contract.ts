import { ServiceChannels } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 文件服务契约。
 *
 * 布局照 ZCode `packages/services/src/file/file.ts`：interface 与同名 const 同文件。
 *
 * 频道名用 `ServiceChannels.File`（ZCode 是 `File: "file"`），不是 "fs"——
 * 与 Node 的 `node:fs` 区分开，避免读代码时误以为这是工具模块。
 */
export interface IFileService {
  listDirectory(input: {
    rootPath: string;
    relativePath: string;
    depth: number;
  }): Promise<Array<{ name: string; relativePath: string; kind: "file" | "directory" }>>;
  readText(input: { rootPath: string; relativePath: string }): Promise<{
    content: string;
    truncated: boolean;
  }>;
}

export const IFileService = createServiceDescriptor<IFileService>(ServiceChannels.File);

import { ServiceChannels, type GitChangesResult, type GitDiffQuery } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * Git 服务契约。
 *
 * 布局照 ZCode `packages/services/src/git/git.ts`：interface 与同名 const 同文件。
 */
export interface IGitService {
  status(input: { rootPath: string }): Promise<{
    isRepository: boolean;
    branch: string | null;
    files: Array<{ path: string; status: string }>;
  }>;
  getChanges(input: { rootPath: string }): Promise<GitChangesResult>;
  diff(input: GitDiffQuery): Promise<{ patch: string }>;
}

export const IGitService = createServiceDescriptor<IGitService>(ServiceChannels.Git);

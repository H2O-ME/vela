import { ServiceChannels } from "@vela/shared";
import type { Project } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 项目服务契约。
 *
 * 布局照 ZCode `packages/services/src/project/contract.ts`：
 * interface 与**同名 const** 同文件，通过 declaration merging 合并。
 */
export interface IProjectService {
  list(): Promise<Project[]>;
  add(input: { rootPath: string; name?: string }): Promise<Project>;
  update(input: { projectId: string; name?: string; pinned?: boolean }): Promise<Project>;
  remove(input: { projectId: string }): Promise<{ ok: true }>;
  /** 记录"最近打开"，用于排序与自动选中。 */
  open(input: { projectId: string }): Promise<Project>;
}

export const IProjectService = createServiceDescriptor<IProjectService>(
  ServiceChannels.Project,
);

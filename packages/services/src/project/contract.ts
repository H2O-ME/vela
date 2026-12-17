import { ServiceChannels } from "@vela/shared";
import type { Project, ProjectChange, ProjectSelection, ProjectSelectionInput, WorkspacePresentation } from "@vela/shared";
import type { Event } from "@vela/rpc";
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
  /** 记录"最近打开"，用于排序与启动兜底。 */
  open(input: { projectId: string }): Promise<Project>;
  /**
   * 上次实际落位的工作区（`settings` KV，Host 唯一所有者）。
   * `sessionId: null` 表示新任务草稿；无有效记录时返回 null。
   */
  getLastSelection(): Promise<ProjectSelection | null>;
  /** 记录一次已落位选择；会话不属于项目、已删或已归档时由 Host 拒绝。 */
  rememberLastSelection(
    input: ProjectSelectionInput,
  ): Promise<ProjectSelection>;
  /** 侧栏项目的实时源（ZCode 项目列表是推送态）：add / update / remove 都推。 */
  onDynamicProjectChanged(params: Record<string, never>): Event<ProjectChange>;
  /**
   * workspace 展示面（ZCode `workspace/readPresentation` 的 Vela 子集）：
   * Host 生成命令目录（内置 + 自定义发现），UI 分组展示。
   * `mode` 恒 `build`——Vela 没有 plan 模式，不伪造该字段。
   */
  readPresentation(input: {
    projectId: string;
  }): Promise<WorkspacePresentation>;
}

export const IProjectService = createServiceDescriptor<IProjectService>(
  ServiceChannels.Project,
);

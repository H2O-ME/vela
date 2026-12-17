import type { Event } from "@vela/rpc";
import type {
  Project,
  ProjectChange,
  ProjectSelection,
  ProjectSelectionInput,
  WorkspacePresentation,
} from "@vela/shared";
import type { IProjectService } from "#src/project/contract.js";
import type { ProjectRepository } from "#src/project-repository.js";
import {
  listProtocolSlashCommands,
  type ListProtocolSlashCommandsOptions,
} from "#src/slash-commands.js";

/**
 * ProjectService 实现。
 *
 * 对齐 ZCode：service 只做"契约 ↔ 仓储"的编排，不写 SQL、不做响应式推送。
 * 写成 class 而不是闭包：`ProxyChannel.fromService` 通过属性枚举方法，
 * 且依赖是显式构造参数。
 */
export class ProjectService implements IProjectService {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly hasActiveWork: (projectId: string) => boolean,
    private readonly commandOptions?: ListProtocolSlashCommandsOptions,
  ) {}

  async list(): Promise<Project[]> {
    return this.projects.list();
  }

  async add(input: { rootPath: string; name?: string }): Promise<Project> {
    return this.projects.add({
      rootPath: input.rootPath,
      ...(input.name !== undefined ? { name: input.name } : {}),
    });
  }

  async update(input: {
    projectId: string;
    name?: string;
    pinned?: boolean;
  }): Promise<Project> {
    return this.projects.update(input.projectId, input);
  }

  onDynamicProjectChanged(): Event<ProjectChange> {
    return (listener) => this.projects.onDidChange(listener);
  }

  async remove(input: { projectId: string }): Promise<{ ok: true }> {
    if (this.hasActiveWork(input.projectId)) throw new Error("project.active-work");
    this.projects.softDelete(input.projectId);
    return { ok: true };
  }

  async open(input: { projectId: string }): Promise<Project> {
    return this.projects.touchOpened(input.projectId);
  }

  async getLastSelection(): Promise<ProjectSelection | null> {
    return this.projects.readLastSelection();
  }

  async rememberLastSelection(
    input: ProjectSelectionInput,
  ): Promise<ProjectSelection> {
    return this.projects.writeLastSelection({
      projectId: input.projectId,
      sessionId: input.sessionId ?? null,
    });
  }

  async readPresentation(input: {
    projectId: string;
  }): Promise<WorkspacePresentation> {
    const project = this.projects.findById(input.projectId);
    if (!project) throw new Error("project.not-found");
    return {
      workspacePath: project.rootPath,
      mode: "build" as const,
      slashCommands: await listProtocolSlashCommands({
        ...this.commandOptions,
        workingDirectory: project.rootPath,
      }),
    };
  }
}

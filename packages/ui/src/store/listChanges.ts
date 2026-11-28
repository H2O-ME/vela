import type { Project, ProjectChange, ProviderChange, ProviderView } from "@vela/shared";

/**
 * 项目 / Provider 列表的变更应用（`applySessionChangeToSessions` 同款模式）：
 * 服务端事件是权威，客户端不猜最终值。
 * upserted 原位替换（保持列表顺序由服务端排序决定），removed 按 id 移除。
 */
export function applyProjectChangeToProjects(
  projects: Project[],
  change: ProjectChange,
): Project[] {
  if (change.kind === "removed") {
    return projects.filter((project) => project.id !== change.projectId);
  }
  const index = projects.findIndex((project) => project.id === change.project.id);
  if (index === -1) return projects;
  const next = [...projects];
  next[index] = change.project;
  return next;
}

export function applyProviderChangeToProviders(
  providers: ProviderView[],
  change: ProviderChange,
): ProviderView[] {
  if (change.kind === "removed") {
    return providers.filter((provider) => provider.id !== change.providerId);
  }
  const index = providers.findIndex((provider) => provider.id === change.provider.id);
  if (index === -1) return [...providers, change.provider];
  const next = [...providers];
  next[index] = change.provider;
  return next;
}

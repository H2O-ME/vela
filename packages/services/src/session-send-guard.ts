import type { ModelSelection } from "@vela/shared";
import type { SessionRepository } from "./session-repository.js";
import type { ProjectRepository } from "./project-repository.js";

/**
 * `send` 前置校验（从 SessionRuntime 拆出，行数上限）。
 *
 * 必须同步执行：`agent.send` 是 fire-and-forget，"模型没配 / 会话忙 /
 * 项目不存在"这类前置错误若不同步抛出，会被吞成日志、用户点了发送毫无反应。
 */
export interface SendGuardDeps {
  sessions: SessionRepository;
  projects: ProjectRepository;
  resolveProviderConfig(providerId: string, modelId: string): {
    baseUrl: string | null;
    apiKey: string | null;
    kind: string;
  } | null;
}

export function assertCanSend(
  deps: SendGuardDeps,
  activeTurns: ReadonlyMap<string, unknown>,
  sessionId: string,
  submittedModel?: ModelSelection,
): {
  session: NonNullable<ReturnType<SessionRepository["findById"]>>;
  project: NonNullable<ReturnType<ProjectRepository["findById"]>>;
  model: ModelSelection;
  providerConfig: {
    baseUrl: string | null;
    apiKey: string | null;
    kind: string;
  };
} {
  const session = deps.sessions.findById(sessionId);
  if (!session) throw new Error("session.not-found");
  if (session.archived) throw new Error("session.archived");
  if (activeTurns.has(sessionId)) throw new Error("session.busy");

  const project = deps.projects.findById(session.projectId);
  if (!project) throw new Error("project.not-found");

  const model = submittedModel ?? session.model;
  if (!model) throw new Error("session.model-not-configured");

  const providerConfig = deps.resolveProviderConfig(model.providerId, model.modelId);
  if (!providerConfig) throw new Error("provider.not-found");

  return { session, project, model, providerConfig };
}

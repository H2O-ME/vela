import type { SessionRepository } from "./session-repository.js";

/**
 * workflow 子会话 turn（ZCode `bootstrap/src/app/workflow-facade.ts`
 * workflowAgentRunner 的宿主化，自 session-runtime.ts 拆出以守行数上限）。
 *
 * ZCode 为子 agent 建一整套 child AgentRuntime（独立 trace/event store）；
 * Vela 的子会话直接复用主 turn 管线：建真实会话行 → 权限模式落库 yolo
 * （workflow child 不在 Guarded 合同内，ZCode mode:"yolo" 同语义）→
 * await startTurn 整轮 → 取最后一条 assistantText 作为 phase 响应。
 * 子会话是真实会话行（侧栏可见），会话快照经 sessionLinks 与 run 关联。
 */
export async function runWorkflowChildTurn(
  input: {
    activityId: string;
    parentSessionId: string;
    prompt: string;
    signal?: AbortSignal;
    onChildSessionStarted?: (event: {
      model?: string;
      sessionId: string;
    }) => void;
  },
  ports: {
    cancel(sessionId: string): void;
    sessions: SessionRepository;
    startTurn(sessionId: string, text: string): Promise<void>;
  },
): Promise<{ model?: string; response: string; sessionId: string }> {
  const parent = ports.sessions.findById(input.parentSessionId);
  if (!parent) throw new Error("session.not-found");
  if (!parent.model) throw new Error("session.model-not-configured");

  const child = ports.sessions.create({
    projectId: parent.projectId,
    // ZCode createSessionId(`workflow_${activityId}`)：标题标记子会话来源。
    title: `workflow_${input.activityId}`,
    model: parent.model,
  });
  ports.sessions.patch(child.id, { permissionMode: "yolo" });
  input.onChildSessionStarted?.({
    model: `${parent.model.providerId}/${parent.model.modelId}`,
    sessionId: child.id,
  });

  // abort → 停掉子会话当前轮（ZCode 直接把 abortSignal 传 executeTurn）。
  const forwardAbort = (): void => ports.cancel(child.id);
  input.signal?.addEventListener("abort", forwardAbort, { once: true });
  try {
    // startTurn 会等整轮结束（submit 才是 fire-and-forget 入口）。
    await ports.startTurn(child.id, input.prompt);
  } finally {
    input.signal?.removeEventListener("abort", forwardAbort);
  }

  // ZCode executeTurn 返回 response 文本；Vela 的轮产物在行里，
  // 取最后一条非流式 assistantText 行（无文本输出时返回空串）。
  let response = "";
  for (const row of ports.sessions.readRows(child.id)) {
    if (row.kind === "assistantText" && row.state !== "streaming") {
      response = row.text;
    }
  }
  return {
    model: `${parent.model.providerId}/${parent.model.modelId}`,
    response,
    sessionId: child.id,
  };
}

import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import type {
  ConversationFrame,
  ConversationRow,
  SessionControl,
} from "@vela/shared";
import {
  EMPTY_CONTROL,
  EMPTY_SUBAGENTS,
  applyDelta,
  emptySessionProjection,
} from "../store/projection.js";
import type { ProjectionState } from "../store/projection.js";
import { useVelaServices } from "../store/StoreProvider.js";
import { ConversationTimeline } from "./ConversationTimeline.js";
import { Button } from "./ui/button.js";
import { t } from "../i18n/messages.js";

/**
 * 子会话只读时间线（ZCode 的 agent side pane）。
 *
 * 为什么不复用 `sessionDataLayer.acquireSession`：数据层的 `publish` 只把
 * 投影推到 `activeSessionId`（那是"当前任务"的唯一出口，侧栏选中态与它绑定）。
 * 子会话是 auxiliary 会话，不占任务列表也不该顶替当前任务，因此这里自建一条
 * 轻量订阅：同样的帧协议、同样的 seq 连续性规则（断档即重新订阅要快照），
 * 但投影只活在这个组件里。
 *
 * 只读边界：
 * - 不渲染 composer / 审批条 / 队列面板（子会话仍可有挂起审批，但裁决入口
 *   属于父会话，ZCode 同样由父会话代理）；
 * - 不退订活动会话的数据层——两条订阅互不影响。
 */
export function SubagentSessionPane({
  sessionId,
}: {
  sessionId: string;
}) {
  const services = useVelaServices();
  const [rows, setRows] = useState<ConversationRow[]>([]);
  const [control, setControl] = useState<SessionControl>(EMPTY_CONTROL);
  const [status, setStatus] = useState<"connecting" | "ready" | "error">(
    "connecting",
  );
  const [error, setError] = useState<string | null>(null);
  // 照 ZCode `SessionSubscriptionErrorPanel.onReconnect`：订阅失败后给可见的
  // 重连入口，不再只能关 tab 重开。计数变化重跑整段订阅（含快照重置）。
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let generation = 0;
    let projection = { ...emptySessionProjection(), seq: -1 };
    let subscription: { dispose(): void } = { dispose: () => undefined };
    setStatus("connecting");
    setError(null);
    setRows([]);

    const subscribe = (): void => {
      generation += 1;
      const current = generation;
      const event = services.agentService.onDynamicSessionEvent({ sessionId });
      subscription.dispose();
      subscription = event((frame: ConversationFrame) => {
        if (current !== generation) return;
        if (frame.payload.kind === "snapshot") {
          const snapshot = frame.payload;
          projection = {
            rows: snapshot.rows.window,
            totalCount: snapshot.rows.totalCount,
            firstRowId: snapshot.rows.firstRowId,
            control: snapshot.control,
            meta: snapshot.meta,
            usage: snapshot.usage,
            pendingInteractions: snapshot.pendingInteractions,
            inputRouting: snapshot.inputRouting,
            queue: snapshot.queue,
            todos: snapshot.todos,
            subagents: snapshot.subagents ?? EMPTY_SUBAGENTS,
            goal: snapshot.goal ?? null,
            logEpoch: snapshot.logEpoch,
            revision: snapshot.revision,
            seq: frame.toSeq,
          };
          setRows(projection.rows);
          setControl(projection.control);
          setStatus("ready");
          return;
        }
        // 与数据层同一条铁律：断档不"修复"，直接重新订阅要新快照。
        if (frame.fromSeq !== projection.seq) {
          setStatus("connecting");
          subscribe();
          return;
        }
        // applyDelta 签名是纯 ProjectionState → ProjectionState，seq 由订阅侧
        // 单独持有（与 sessionDataLayer 的 `{...next, seq: frame.toSeq}` 同形）。
        const { seq: _seq, ...state } = projection;
        let next: ProjectionState = state;
        for (const delta of frame.payload.deltas) next = applyDelta(next, delta);
        projection = { ...next, seq: frame.toSeq };
        setRows(projection.rows);
        setControl(projection.control);
        setStatus("ready");
      });
    };

    subscribe();
    // 子会话若已被清理（归档管理永久删除等），订阅会失败 → 给可见出口。
    const timer = window.setTimeout(() => {
      setStatus((value) => (value === "connecting" ? "error" : value));
      setError((value) => value ?? t("subagent.pane.notFound"));
    }, 10_000);

    return () => {
      window.clearTimeout(timer);
      generation += 1;
      subscription.dispose();
    };
  }, [services, sessionId, retryCount]);

  // 子会话不渲染 composer（ZCode readOnly pane 的 `composerNode = null` 同边界）：
  // 底部不再放"只读说明"条——ZCode 的 readOnly 分支只有状态胶囊与
  // workspaceReadOnlyReason，观察视图两者都缺席。
  // 照 ZCode `SubagentSessionSidePane`：只读 pane 不渲染标题头（tab 已带
  // 头像与标题，`ConversationHeader` 在 ZCode 里本身就是 sr-only）。
  if (status === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-ui-sm text-[var(--color-foreground-subtle)]">
          {error ?? t("subagent.pane.notFound")}
        </p>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setRetryCount((value) => value + 1)}
        >
          {t("subagent.pane.retry")}
        </Button>
      </div>
    );
  }
  if (status === "connecting") {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-ui-sm text-[var(--color-foreground-subtlest)]">
        <LoaderCircle className="size-3.5 animate-spin" strokeWidth={2} />
        {t("common.loading")}
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 只读视图仍要能看到自己的失败原因（照 ZCode `v4-subagent-readonly-error`）：
          子会话出错时轮次不会在父会话里留横幅，不在这里呈现就只剩一行"已完成"。 */}
      {control.lastError ? (
        <div
          role="alert"
          className="mx-4 mt-3 shrink-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-hover)] px-3 py-2 text-ui-base text-[var(--color-danger)]"
        >
          {control.lastError.message}
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <ConversationTimeline
          rows={rows}
          sessionId={sessionId}
          running={control.phase === "running"}
        />
      </div>
    </div>
  );
}

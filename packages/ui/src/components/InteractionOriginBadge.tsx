import type { PendingInteraction } from "@vela/shared";
import { t } from "../i18n/messages.js";
import { cn } from "../lib/cn.js";
import { WorkflowAgentFace } from "./workflow/WorkflowAgentFace.js";

/**
 * 审批请求的来源徽标（照 ZCode `InteractionRequestOriginBadge`）。
 *
 * 子代理派的请求按 broker 规则落在**父会话**的 `pendingInteractions` 里，
 * 不标来源用户不知道这条请求为什么会出现。ZCode 与 Vela 的差别只有排版：
 * ZCode 把徽标放在 dialog 头部的独立一行；Vela 的审批条更窄，所以在同一行
 * 里用瓦片脸 + 「子智能体 · 描述」，完整换行避免长名称被裁切。
 */
export function InteractionOriginBadge({
  origin,
  className,
}: {
  origin: PendingInteraction["origin"] | undefined;
  className?: string;
}) {
  // 只有子代理来源有徽标语义；其它 origin（人工/自动）不在这里出现。
  if (origin?.kind !== "subagent") return null;

  const description = origin.description?.trim();
  const label = description
    ? t("chat.interactionOrigin.subagent.named", { description })
    : t("chat.interactionOrigin.subagent");
  const title = !origin.agentType
    ? label
    : description
      ? t("chat.interactionOrigin.subagent.titleNamed", {
          agentType: origin.agentType,
          description,
        })
      : t("chat.interactionOrigin.subagent.title", { agentType: origin.agentType });

  return (
    <span
      title={title}
      data-interaction-origin-badge="subagent"
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-ui-sm text-[var(--color-foreground-subtle)]",
        "[overflow-wrap:anywhere]",
        className,
      )}
    >
      <WorkflowAgentFace
        avatarIndex={undefined}
        name={origin.agentType || origin.agentId}
        state="idle"
        idle
        className="size-4 min-h-4! min-w-4!"
      />
      <span className="min-w-0 break-words">{label}</span>
    </span>
  );
}

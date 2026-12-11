import { memo } from "react";
import type { GoalState } from "@vela/shared";
import { t } from "../i18n/messages.js";

/**
 * 目标横幅（照 ZCode `v4/ConversationGoalBanner.tsx`）。
 *
 * 只展示投影：标签 + 目标全文（截断）+ 状态·迭代徽标。
 * 暂停/恢复/清除是控制面命令，走 `/goal` 文本入口，不在横幅上放按钮——
 * ZCode 横幅同样只读，操作统一收敛到命令面。
 * memo：goal 不变时不随 SessionPane 其他状态重渲染。
 */
export const ConversationGoalBanner = memo(function ConversationGoalBanner({
  goal,
}: {
  goal: GoalState;
}) {
  return (
    <div
      data-goal-status={goal.status}
      className="flex items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-ui-sm"
    >
      <span className="text-[var(--color-foreground-subtle)]">
        {t("chat.goal.banner.title")}
      </span>
      <span className="min-w-0 flex-1 truncate text-[var(--color-foreground)]">
        {goal.objective}
      </span>
      <span className="shrink-0 rounded border border-[var(--color-border)] px-1.5 py-0.5 text-[var(--color-foreground-subtle)]">
        {t(`chat.goal.status.${goal.status}`)} · #{goal.iteration}
      </span>
    </div>
  );
});

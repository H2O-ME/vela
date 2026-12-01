import type { ReactNode } from "react";

/**
 * composer 状态行（照 ZCode `ConversationStatusPanel.tsx` 的 `ComposerStatusRow`）。
 *
 * 计划胶囊与子智能体活动胶囊是**同一行里的兄弟**：ZCode 把 todo / git /
 * activity 三种 `StatusCapsule` 都挂在 composer 内的这一个居中 flex 行上
 * （`items-center justify-center gap-2 pb-4`），而不是各自一行。之前 Vela
 * 每个胶囊自带 `pb-4` 外层容器，两个胶囊同时出现时会叠出双份行距，
 * 视觉上像两块互相独立的横条。
 *
 * 空行收起用 `empty:hidden`（ZCode 同款）：两个胶囊都返回 null 时容器不占高度，
 * composer 上沿的间距与没有状态行时完全一致。
 */
export function ComposerStatusRow({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 @md/conversation:px-6">
      <div
        data-composer-status-row
        className="flex min-w-0 max-w-full items-center justify-center gap-2 pb-4 empty:hidden @max-[640px]:gap-1"
      >
        {children}
      </div>
    </div>
  );
}

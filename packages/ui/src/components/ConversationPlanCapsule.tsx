import { useCallback, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Circle,
  ListChecks,
} from "lucide-react";
import type { TodoItem } from "@vela/shared";
import { summarizeTodos } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { MenuPopover } from "./ui/menu-popover.js";

/**
 * 计划胶囊（照 ZCode `ConversationStatusPanel` 的 todo StatusCapsule）。
 *
 * 位置在 composer 上方：TodoWrite 更新后立刻反映「已完成 N/M」，点击展开
 * 当前清单。展开是**向上浮出的 popover**（ZCode PopoverContent side=top /
 * align=center 同语义）：盖在时间线内容上，dock 高度不变——之前用文档流
 * 面板向下撑开，8 项清单会把整个 dock 顶出 400px，观感就是"内容被顶飞"。
 * 清单是会话状态（随快照下发），切会话不会串。
 */
export function ConversationPlanCapsule() {
  const todos = useVelaStore((state) => state.todos);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusCurrent = useCallback((node: HTMLDivElement | null) => {
    node
      ?.querySelector('[data-plan-status="in_progress"]')
      ?.scrollIntoView({ block: "nearest" });
  }, []);
  if (todos.length === 0) return null;

  const summary = summarizeTodos(todos);
  const completed = summary.completed === summary.total;
  const status = completed
    ? "completed"
    : summary.inProgress > 0
      ? "running"
      : "pending";
  const Icon = completed ? CheckCircle2 : ListChecks;

  return (
    // 照 ZCode `ConversationStatusPanel` 的 todo StatusCapsule：居中的紧凑
    // 药丸（h-8 rounded-full、0.5px input 边框、input 底色 + backdrop-blur、
    // composer 软阴影），不是通栏卡片；图标 + 状态文案 + N/M 计数。
    // 外层不再自带行容器：胶囊是 `ComposerStatusRow` 里的一个 flex 兄弟
    // （ZCode todo / activity 同排），行距由那一层统一承担。
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        data-status-capsule="todo"
        onClick={() => setOpen((value) => !value)}
        className="flex h-8 min-w-min max-w-64 items-center gap-1.5 rounded-full border-[0.5px] border-[var(--color-input-border)] bg-[var(--color-input)] pl-2 pr-2.5 text-ui-base text-[var(--color-foreground)] shadow-[var(--shadow-composer-soft)] backdrop-blur-md transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        <Icon
          className={cn(
            "size-4 shrink-0",
            completed
              ? "text-[var(--color-success)]"
              : "text-[var(--color-foreground-subtle)]",
          )}
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span className="min-w-0 truncate">
          {t(`chat.capsule.todo.${status}`)}
        </span>
        <span className="shrink-0 text-ui-sm tabular-nums text-[var(--color-foreground-subtle)]">
          {summary.completed}/{summary.total}
        </span>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 text-[var(--color-foreground-subtlest)] transition-transform",
            open && "rotate-180",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
      </button>
      {/* 内容类照 ZCode PopoverContent：w-80、圆角 xl、p-2、状态面板投影、
          限高滚动（collisionPadding 的 12px 视口夹取由 MenuPopover 的 8px 承担）。 */}
      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align="center"
        side="top"
        className="w-80 max-h-[min(60dvh,60vh)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl p-2 shadow-[var(--shadow-status-panel)]"
      >
        {/* 照 ZCode PlanStatusSection：展开后把当前进行项滚进可见区，
            长清单不用手动找「处理中」在哪。 */}
        <div ref={focusCurrent} className="flex flex-col gap-0.5">
          {todos.map((todo, index) => (
            <TodoRow key={`${index}:${todo.content}`} todo={todo} />
          ))}
        </div>
      </MenuPopover>
    </>
  );
}

/**
 * 清单项照 ZCode `PlanStatusSection`：行 hover、状态图标 + 文本着色，
 * 无优先级徽标。进行项不用旋转图标（ZCode 文档明确：静态图标避免
 * 大量 toolcall 同时 streaming 时持续触发动画渲染开销），用右箭头。
 */
function TodoRow({ todo }: { todo: TodoItem }) {
  const done = todo.status === "completed";
  const running = todo.status === "in_progress";
  return (
    <div
      data-plan-status={todo.status}
      className="flex min-h-8 items-start gap-2 rounded-lg px-2 py-1.5 text-ui-base hover:bg-[var(--color-hover)]"
    >
      {done ? (
        <CheckCircle2
          className="mt-0.5 size-3.5 shrink-0 text-[var(--color-success)]"
          strokeWidth={2}
          aria-hidden="true"
        />
      ) : running ? (
        <ArrowRight
          className="mt-0.5 size-3.5 shrink-0 text-[var(--color-foreground)]"
          strokeWidth={2}
          aria-hidden="true"
        />
      ) : (
        <Circle
          className="mt-0.5 size-3.5 shrink-0 text-[var(--color-foreground-subtlest)]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      )}
      <span
        className={cn(
          "min-w-0 flex-1 break-words leading-5",
          done
            ? "text-[var(--color-foreground-subtlest)] line-through"
            : running
              ? "text-[var(--color-foreground)]"
              : "text-[var(--color-foreground-subtle)]",
        )}
      >
        {todo.content}
      </span>
    </div>
  );
}

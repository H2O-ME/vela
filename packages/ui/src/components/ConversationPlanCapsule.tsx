import { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Circle,
  CircleDashed,
  ListChecks,
} from "lucide-react";
import type { TodoItem } from "@vela/shared";
import { summarizeTodos } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { CollapsiblePanel } from "./ui/collapsible.js";

/**
 * 计划胶囊（照 ZCode `ConversationStatusPanel` 的 todo capsule）。
 *
 * 位置在 composer 上方：TodoWrite 更新后立刻反映「已完成 N/M」，点击展开
 * 当前清单。清单是会话状态（随快照下发），切会话不会串。
 */
export function ConversationPlanCapsule() {
  const todos = useVelaStore((state) => state.todos);
  const [open, setOpen] = useState(false);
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
    // 胶囊行下方 pb-4（ZCode ComposerStatusRow 同款）：与输入卡之间留
    // 状态行的标准间距，不做顶部 padding。
    <div className="mx-auto w-full max-w-6xl px-4 pb-4 @md/conversation:px-6">
      <div className="flex flex-col items-center">
        <button
          type="button"
          aria-expanded={open}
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
        <CollapsiblePanel open={open}>
          {/* 展开清单照 ZCode popover 内容形态：向上浮出的圆角面板同样式，
              这里用文档流面板表达（无 Radix Popover），宽窄随胶囊容器。 */}
          <div className="mt-2 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] p-2 shadow-[var(--shadow-menu)]">
            <div className="flex flex-col gap-0.5">
              {todos.map((todo, index) => (
                <TodoRow key={`${index}:${todo.content}`} todo={todo} />
              ))}
            </div>
          </div>
        </CollapsiblePanel>
      </div>
    </div>
  );
}

/** 清单项照 ZCode `PlanStatusSection`：行 hover、状态图标 + 文本着色，无优先级徽标。 */
function TodoRow({ todo }: { todo: TodoItem }) {
  const done = todo.status === "completed";
  const running = todo.status === "in_progress";
  return (
    <div className="flex min-h-8 items-start gap-2 rounded-lg px-2 py-1.5 text-ui-base hover:bg-[var(--color-hover)]">
      {done ? (
        <CheckCircle2
          className="mt-0.5 size-3.5 shrink-0 text-[var(--color-success)]"
          strokeWidth={2}
          aria-hidden="true"
        />
      ) : running ? (
        <CircleDashed
          className="mt-0.5 size-3.5 shrink-0 animate-spin text-[var(--color-foreground)]"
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

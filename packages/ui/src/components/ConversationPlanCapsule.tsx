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
    <div className="mx-auto w-full max-w-6xl px-4 pb-1 @md/conversation:px-6">
      <div className="overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-card)]">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex h-8 w-full items-center gap-2 px-2.5 text-left text-ui-base text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-hover)]"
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
          <span className="min-w-0 flex-1 truncate font-medium">
            {t(`chat.capsule.todo.${status}`)}
          </span>
          <span className="shrink-0 font-mono text-ui-sm tabular-nums text-[var(--color-foreground-subtle)]">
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
          <div className="flex flex-col gap-1 border-t border-[var(--color-border)] px-2.5 py-2">
            {todos.map((todo, index) => (
              <TodoRow key={`${index}:${todo.content}`} todo={todo} />
            ))}
          </div>
        </CollapsiblePanel>
      </div>
    </div>
  );
}

function TodoRow({ todo }: { todo: TodoItem }) {
  const done = todo.status === "completed";
  const running = todo.status === "in_progress";
  return (
    <div className="flex min-w-0 items-start gap-2 text-ui-base">
      {done ? (
        <CheckCircle2
          className="mt-0.5 size-3.5 shrink-0 text-[var(--color-success)]"
          strokeWidth={2}
          aria-hidden="true"
        />
      ) : running ? (
        <CircleDashed
          className="mt-0.5 size-3.5 shrink-0 animate-spin text-[var(--color-accent)]"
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
          "min-w-0 flex-1 break-words",
          done
            ? "text-[var(--color-foreground-subtlest)] line-through"
            : running
              ? "text-[var(--color-foreground)]"
              : "text-[var(--color-foreground-subtle)]",
        )}
      >
        {todo.content}
      </span>
      {todo.priority === "high" ? (
        <span className="shrink-0 rounded-sm bg-[var(--color-warning-surface)] px-1 text-ui-xs text-[var(--color-warning)]">
          P1
        </span>
      ) : null}
    </div>
  );
}

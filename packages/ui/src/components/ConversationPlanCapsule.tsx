import { useCallback } from "react";
import { ArrowRight, CheckCircle2, Circle, ListChecks } from "lucide-react";
import { summarizeTodos } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { StatusCapsule } from "./ComposerStatusRow.js";

export function ConversationPlanCapsule() {
  const todos = useVelaStore((state) => state.todos);
  const focusCurrent = useCallback((list: HTMLUListElement | null) => {
    list?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: "nearest" });
  }, []);
  if (!todos.length) return null;
  const { completed, total, inProgress } = summarizeTodos(todos);
  const status = completed === total ? "completed" : inProgress ? "running" : "pending";
  return (
    <StatusCapsule id="todo" label={t(`chat.capsule.todo.${status}`)} secondary={`${completed}/${total}`}
      icon={completed === total ? <CheckCircle2 className="size-4 text-success" /> : <ListChecks className="size-4" />}>
      {() => (
        <section data-status-section="plan" className="min-w-0">
          <ul ref={focusCurrent}>
            {todos.map((todo, index) => {
              const done = todo.status === "completed";
              const active = todo.status === "in_progress";
              const Mark = done ? CheckCircle2 : active ? ArrowRight : Circle;
              return (
                <li key={`${index}:${todo.content}`} data-plan-status={todo.status} aria-current={active ? "step" : undefined}
                  className="flex min-h-8 items-start gap-2 rounded-lg px-2 py-1.5 text-ui-base hover:bg-hover">
                  <Mark className={cn("mt-0.5 size-3.5 shrink-0", done ? "text-success" : active ? "text-foreground" : "text-foreground-subtlest")} aria-hidden />
                  <span title={todo.content} className={cn("min-w-0 flex-1 leading-5 wrap-anywhere select-text", done ? "text-foreground-subtlest line-through" : "text-foreground")}>
                    {todo.content}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </StatusCapsule>
  );
}

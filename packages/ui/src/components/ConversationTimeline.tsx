import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Loader2, Terminal, X } from "lucide-react";
import type { ConversationRow, ConversationRowOf } from "@vela/shared";
import { cn } from "../lib/cn.js";

/**
 * 会话时间线。
 *
 * 渲染策略与 ZCode 的 ConversationTimeline 一致：按行渲染，不对行做分组归纳。
 * 唯一的聚合是"连续的同名工具调用"折叠——实际使用中 Agent 常连续读多个文件，
 * 展开成十几个独立块会淹没真正的关键信息。
 */
export function ConversationTimeline({
  rows,
  emptyState,
}: {
  rows: ConversationRow[];
  emptyState: React.ReactNode;
}) {
  const scroller = useStickToBottom(rows);
  const grouped = useMemo(() => groupRows(rows), [rows]);

  if (rows.length === 0) {
    return <div className="flex min-h-0 flex-1 items-center justify-center">{emptyState}</div>;
  }

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-6 py-6">
        {grouped.map((entry) =>
          entry.kind === "toolGroup" ? (
            <ToolGroup key={entry.key} rows={entry.rows} />
          ) : (
            <RowView key={entry.row.rowId} row={entry.row} />
          ),
        )}
      </div>
    </div>
  );
}

type TimelineEntry =
  | { kind: "row"; row: ConversationRow }
  | { kind: "toolGroup"; key: string; rows: ConversationRowOf<"toolCall">[] };

function groupRows(rows: ConversationRow[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let pending: ConversationRowOf<"toolCall">[] = [];

  const flush = () => {
    if (pending.length === 0) return;
    // 单个工具调用独立显示；只有 2 个以上才折叠，否则折叠反而增加一次点击成本。
    if (pending.length === 1) {
      const only = pending[0];
      if (only) entries.push({ kind: "row", row: only });
    } else {
      const first = pending[0];
      entries.push({
        kind: "toolGroup",
        key: "grp_" + String(first?.rowId ?? 0),
        rows: pending,
      });
    }
    pending = [];
  };

  for (const row of rows) {
    if (row.kind === "toolCall") {
      pending.push(row);
      continue;
    }
    flush();
    entries.push({ kind: "row", row });
  }
  flush();

  return entries;
}

function RowView({ row }: { row: ConversationRow }) {
  switch (row.kind) {
    case "userInput":
      return <UserMessage text={row.text} />;
    case "assistantText":
      return <AssistantMessage text={row.text} streaming={row.streaming} />;
    case "reasoning":
      return null;
    case "toolCall":
      return <ToolCallCard row={row} />;
    case "turnDivider":
      return <TurnDivider row={row} />;
    case "notice":
      return <Notice level={row.level} text={row.text} />;
  }
}

function UserMessage({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl rounded-br-sm bg-[var(--color-user-bubble)] px-3.5 py-2.5 text-ui-base leading-relaxed text-[var(--color-foreground)] select-text">
        {text}
      </div>
    </div>
  );
}

function AssistantMessage({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="whitespace-pre-wrap break-words text-ui-base leading-relaxed text-[var(--color-foreground)] select-text">
        {text}
        {streaming ? <StreamingCaret /> : null}
      </div>
    </div>
  );
}

function StreamingCaret() {
  return (
    <span
      className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-[var(--color-foreground-muted)]"
      aria-hidden="true"
    />
  );
}

function TurnDivider({ row }: { row: ConversationRowOf<"turnDivider"> }) {
  const label =
    row.state === "running"
      ? "Working"
      : row.state === "completed"
        ? "Done"
        : row.state === "cancelled"
          ? "Stopped"
          : "Failed";

  return (
    <div className="flex items-center gap-2 py-0.5 text-ui-xs text-[var(--color-foreground-faint)]">
      <span className="h-px flex-1 bg-[var(--color-border)]" />
      <span className="flex items-center gap-1.5">
        {row.state === "running" ? <Loader2 className="size-3 animate-spin" strokeWidth={2} /> : null}
        <span>{label}</span>
        {row.modelLabel ? <span className="opacity-60">{row.modelLabel}</span> : null}
        {row.inputTokens !== null || row.outputTokens !== null ? (
          <span className="opacity-60">
            {String(row.inputTokens ?? 0)}↑ {String(row.outputTokens ?? 0)}↓
          </span>
        ) : null}
      </span>
      <span className="h-px flex-1 bg-[var(--color-border)]" />
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  inputStreaming: "preparing",
  pendingApproval: "waiting",
  running: "running",
  success: "done",
  error: "error",
  cancelled: "cancelled",
};

function ToolCallCard({ row }: { row: ConversationRowOf<"toolCall"> }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = row.toolName === "bash" ? Terminal : ChevronRight;

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        {expanded ? (
          <ChevronDown className="size-3 flex-none text-[var(--color-foreground-faint)]" strokeWidth={2} />
        ) : (
          <ChevronRight className="size-3 flex-none text-[var(--color-foreground-faint)]" strokeWidth={2} />
        )}
        <Icon className="size-3.5 flex-none text-[var(--color-foreground-muted)]" strokeWidth={1.8} />
        <span className="text-ui-sm font-medium text-[var(--color-foreground)]">{row.toolName}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-[var(--color-foreground-faint)]">
          {summarizeToolInput(row)}
        </span>
        <ToolStatusBadge status={row.status} />
      </button>

      {expanded ? (
        <div className="border-t border-[var(--color-border)] px-2.5 py-2">
          {row.input !== null ? (
            <Section label="Input">
              <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-muted)]">
                {JSON.stringify(row.input, null, 2)}
              </pre>
            </Section>
          ) : null}
          {row.output !== null ? (
            <Section label="Output">
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-xs leading-relaxed text-[var(--color-foreground)]">
                {row.output}
              </pre>
            </Section>
          ) : null}
          {row.error !== null ? (
            <Section label="Error">
              <pre className="whitespace-pre-wrap break-words font-mono text-ui-xs leading-relaxed text-[var(--color-danger)]">
                {row.error}
              </pre>
            </Section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-1 first:pt-0 last:pb-0">
      <span className="text-ui-xs font-medium uppercase tracking-wide text-[var(--color-foreground-faint)]">
        {label}
      </span>
      {children}
    </div>
  );
}

function ToolStatusBadge({ status }: { status: string }) {
  const tone =
    status === "success"
      ? "text-[var(--color-success)]"
      : status === "error"
        ? "text-[var(--color-danger)]"
        : status === "cancelled"
          ? "text-[var(--color-foreground-faint)]"
          : "text-[var(--color-foreground-muted)]";

  return (
    <span className={cn("flex flex-none items-center gap-1 text-ui-xs", tone)}>
      {status === "running" || status === "inputStreaming" || status === "pendingApproval" ? (
        <Loader2 className="size-2.5 animate-spin" strokeWidth={2.5} />
      ) : status === "success" ? (
        <Check className="size-2.5" strokeWidth={2.5} />
      ) : status === "error" || status === "cancelled" ? (
        <X className="size-2.5" strokeWidth={2.5} />
      ) : null}
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

function ToolGroup({ rows }: { rows: ConversationRowOf<"toolCall">[] }) {
  const [expanded, setExpanded] = useState(false);
  const uniqueNames = [...new Set(rows.map((row) => row.toolName))];
  const running = rows.some(
    (row) => row.status === "running" || row.status === "inputStreaming",
  );

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        {expanded ? (
          <ChevronDown className="size-3 flex-none text-[var(--color-foreground-faint)]" strokeWidth={2} />
        ) : (
          <ChevronRight className="size-3 flex-none text-[var(--color-foreground-faint)]" strokeWidth={2} />
        )}
        <span className="text-ui-sm text-[var(--color-foreground)]">
          {String(rows.length)} tool calls
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-[var(--color-foreground-faint)]">
          {uniqueNames.join(", ")}
        </span>
        {running ? (
          <Loader2
            className="size-2.5 flex-none animate-spin text-[var(--color-foreground-muted)]"
            strokeWidth={2.5}
          />
        ) : null}
      </button>

      {expanded ? (
        <div className="flex flex-col gap-1 pl-3">
          {rows.map((row) => (
            <ToolCallCard key={row.rowId} row={row} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Notice({ level, text }: { level: string; text: string }) {
  const tone =
    level === "error"
      ? "border-[var(--color-danger)]/30 bg-[var(--color-danger-surface)] text-[var(--color-danger)]"
      : level === "warning"
        ? "border-[var(--color-warning)]/30 bg-[var(--color-warning-surface)] text-[var(--color-warning)]"
        : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-foreground-muted)]";

  return (
    <div className={cn("rounded-lg border px-3 py-2 text-ui-sm leading-relaxed", tone)}>
      <span className="whitespace-pre-wrap break-words select-text">{text}</span>
    </div>
  );
}

/** 工具调用的输入摘要：单行，用于折叠态快速识别"它到底在干什么"。 */
function summarizeToolInput(row: ConversationRowOf<"toolCall">): string {
  if (row.inputText.trim().length > 0 && row.input === null) return row.inputText;

  const input = row.input;
  if (typeof input === "object" && input !== null) {
    const record = input as Record<string, unknown>;
    for (const key of ["file_path", "pattern", "command", "path"]) {
      const value = record[key];
      if (typeof value === "string") return value;
    }
  }
  return "";
}

function useStickToBottom(dependency: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const onScroll = () => {
      const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
      stickRef.current = distance < 64;
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const element = ref.current;
    if (!element || !stickRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [dependency]);

  return ref;
}

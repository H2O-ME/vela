import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Loader2, Terminal, X } from "lucide-react";
import type { ConversationRow, ConversationRowOf } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";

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
  /** 仅在 rows 为空时渲染。草稿首页由 Workbench 的 hero 布局接管，可为 null。 */
  emptyState?: React.ReactNode;
}) {
  const scroller = useStickToBottom(rows);
  const grouped = useMemo(() => groupRows(rows), [rows]);

  if (rows.length === 0) {
    if (!emptyState) return null;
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
    case "turnHeader":
      return <TurnHeader row={row} />;
    case "userInput":
      return <UserMessage text={row.text} />;
    case "assistantText":
      return <AssistantMessage text={row.text} state={row.state} />;
    case "reasoning":
      return <ReasoningBlock text={row.text} state={row.state} />;
    case "toolCall":
      return <ToolCallCard row={row} />;
    case "timelineMarker":
      return <TimelineMarker row={row} />;
    case "unreadable":
      // 逐行降级：读不懂的行只影响它自己，不影响整份快照（ZCode 同规则）。
      return (
        <div className="rounded-lg border border-dashed border-[var(--color-border)] px-3 py-2 text-ui-xs text-[var(--color-foreground-subtlest)]">
          {t("chat.row.unreadable", { kind: row.sourceKind })}
        </div>
      );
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

function AssistantMessage({
  text,
  state,
}: {
  text: string;
  state: ConversationRowOf<"assistantText">["state"];
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="whitespace-pre-wrap break-words text-ui-base leading-relaxed text-[var(--color-foreground)] select-text">
        {text}
        {state === "streaming" ? <StreamingCaret /> : null}
      </div>
      {state === "interrupted" || state === "failed" ? (
        <span className="text-ui-xs text-[var(--color-foreground-subtlest)]">
          {state === "interrupted" ? t("chat.status.interrupted") : t("chat.status.failed")}
        </span>
      ) : null}
    </div>
  );
}

function ReasoningBlock({
  text,
  state,
}: {
  text: string;
  state: ConversationRowOf<"reasoning">["state"];
}) {
  return (
    <div className="flex flex-col gap-1 border-l-2 border-[var(--color-border)] pl-3">
      <span className="text-ui-xs font-medium uppercase tracking-wide text-[var(--color-foreground-subtlest)]">
        {t("chat.reasoning.thought")}{state === "streaming" ? "…" : ""}
      </span>
      <div className="whitespace-pre-wrap break-words text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)] select-text">
        {text}
      </div>
    </div>
  );
}

function StreamingCaret() {
  return (
    <span
      className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-[var(--color-foreground-subtle)]"
      aria-hidden="true"
    />
  );
}

/** turn 边界。状态闭集照 ZCode：completedSuccess / completedInterrupted / failed。 */
function TurnHeader({ row }: { row: ConversationRowOf<"turnHeader"> }) {
  const label =
    row.state === "running"
      ? t("chat.turn.running")
      : row.state === "completedSuccess"
        ? t("chat.turn.completedSuccess")
        : row.state === "completedInterrupted"
          ? t("chat.turn.completedInterrupted")
          : t("chat.turn.failed");

  return (
    <div className="flex items-center gap-2 py-0.5 text-ui-xs text-[var(--color-foreground-subtlest)]">
      <span className="h-px flex-1 bg-[var(--color-border)]" />
      <span className="flex items-center gap-1.5">
        {row.state === "running" ? <Loader2 className="size-3 animate-spin" strokeWidth={2} /> : null}
        <span>{label}</span>
        {row.outputTokens !== undefined ? (
          <span className="opacity-60">{String(row.outputTokens)}↓</span>
        ) : null}
      </span>
      <span className="h-px flex-1 bg-[var(--color-border)]" />
    </div>
  );
}

function TimelineMarker({ row }: { row: ConversationRowOf<"timelineMarker"> }) {
  const marker = row.marker;
  if (marker.type !== "compact") return null;

  const label =
    marker.status === "running"
      ? t("chat.contextCompaction.started")
      : marker.status === "success"
        ? t("chat.contextCompaction.completed")
        : marker.status === "noop"
          ? t("chat.contextCompaction.skipped")
          : marker.status === "cancelled"
            ? t("chat.contextCompaction.interrupted")
            : t("chat.contextCompaction.failed");

  return (
    <div className="flex items-center gap-2 py-0.5 text-ui-xs text-[var(--color-foreground-subtlest)]">
      <span className="h-px flex-1 bg-[var(--color-border)]" />
      <span className="flex items-center gap-1.5">
        {marker.status === "running" ? (
          <Loader2 className="size-3 animate-spin" strokeWidth={2} />
        ) : null}
        <span>{label}</span>
      </span>
      <span className="h-px flex-1 bg-[var(--color-border)]" />
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  inputStreaming: t("chat.toolCall.status.inputStreaming"),
  pendingApproval: t("chat.toolCall.status.pendingApproval"),
  running: t("chat.toolCall.status.running"),
  success: t("chat.toolCall.status.success"),
  error: t("chat.toolCall.status.error"),
  cancelled: t("chat.toolCall.status.cancelled"),
};

function ToolCallCard({ row }: { row: ConversationRowOf<"toolCall"> }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = row.toolName === "Bash" ? Terminal : ChevronRight;

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)]">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        {expanded ? (
          <ChevronDown className="size-3 flex-none text-[var(--color-foreground-subtlest)]" strokeWidth={2} />
        ) : (
          <ChevronRight className="size-3 flex-none text-[var(--color-foreground-subtlest)]" strokeWidth={2} />
        )}
        <Icon className="size-3.5 flex-none text-[var(--color-foreground-subtle)]" strokeWidth={1.8} />
        <span className="text-ui-sm font-medium text-[var(--color-foreground)]">{row.toolName}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-[var(--color-foreground-subtlest)]">
          {summarizeToolInput(row)}
        </span>
        <ToolStatusBadge status={row.status} />
      </button>

      {expanded ? (
        <div className="border-t border-[var(--color-border)] px-2.5 py-2">
          {row.input !== undefined ? (
            <Section label={t("chat.toolCall.input")}>
              <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-subtle)]">
                {JSON.stringify(row.input, null, 2)}
              </pre>
            </Section>
          ) : null}
          {row.output !== undefined ? (
            <Section label={t("chat.toolCall.output")}>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-xs leading-relaxed text-[var(--color-foreground)]">
                {row.output.text}
              </pre>
              {row.output.truncated !== undefined ? (
                <span className="text-ui-xs text-[var(--color-foreground-subtlest)]">
                  {t("chat.toolCall.truncatedOutput", {
                    bytes: String(row.output.truncated.totalBytes),
                  })}
                </span>
              ) : null}
            </Section>
          ) : null}
          {row.error !== undefined ? (
            <Section label={t("chat.toolCall.error")}>
              <div className="flex flex-col gap-1">
                {/* code 与 message 分开呈现：code 是稳定可判的分支标识（可被复制、
                    可被日志检索），message 是给人读的解释。合成一行会让两者都变模糊。 */}
                <code className="font-mono text-ui-xs text-[var(--color-danger)]">
                  {row.error.code}
                </code>
                {row.error.message ? (
                  <pre className="whitespace-pre-wrap break-words font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-subtle)]">
                    {row.error.message}
                  </pre>
                ) : null}
              </div>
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
      <span className="text-ui-xs font-medium uppercase tracking-wide text-[var(--color-foreground-subtlest)]">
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
          ? "text-[var(--color-foreground-subtlest)]"
          : "text-[var(--color-foreground-subtle)]";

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
          <ChevronDown className="size-3 flex-none text-[var(--color-foreground-subtlest)]" strokeWidth={2} />
        ) : (
          <ChevronRight className="size-3 flex-none text-[var(--color-foreground-subtlest)]" strokeWidth={2} />
        )}
        <span className="text-ui-sm text-[var(--color-foreground)]">
          {t("chat.toolCall.groupCount", { count: String(rows.length) })}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-ui-xs text-[var(--color-foreground-subtlest)]">
          {uniqueNames.join(", ")}
        </span>
        {running ? (
          <Loader2
            className="size-2.5 flex-none animate-spin text-[var(--color-foreground-subtle)]"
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

/** 工具调用的输入摘要：单行，用于折叠态快速识别"它到底在干什么"。 */
function summarizeToolInput(row: ConversationRowOf<"toolCall">): string {
  if (row.inputText.trim().length > 0 && row.input === undefined) return row.inputText;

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

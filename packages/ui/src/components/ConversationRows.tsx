import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Brain,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Search,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import type { ConversationRow, ConversationRowOf } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { formatMessageTimeLabel } from "../lib/messageTimeLabel.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import { useBottomFollowingScroll } from "../lib/scrollMask.js";
import { t, type MessageId } from "../i18n/messages.js";
import { CollapsiblePanel } from "./ui/collapsible.js";
import { MarkdownMessage } from "./MarkdownMessage.js";
import { UserInputAttachments } from "./UserInputAttachments.js";

/**
 * 主对话流的行渲染。
 *
 * 对照 ZCode：
 * - `v4/ConversationRowView.tsx` 的 ReasoningRowView：思考默认收起，只留
 *   `思考 · 持续了 N 秒` trigger；展开后才是可滚动的原文，最大高度 60。
 * - `components/ai-elements/reasoning.tsx`：流式且收起时右侧展示最后一行摘要。
 * - `ToolCallBlocks/renderers/execute.tsx` + `ToolSummaryRow.tsx`：工具调用是
 *   一行扁平摘要（图标 + 类别 + 内容 + hover 箭头），不是带边框的卡片。
 * - `v4/ConversationUserInputBubble.tsx`：用户气泡是 border + surface 的
 *   右对齐气泡，`rounded-tr-xs` 指向头像侧，不是实心灰块。
 * - 助手正文走 Markdown（ZCode MessageResponse），不是 pre-wrap 纯文本。
 */
export function ConversationRowView({ row }: { row: ConversationRow }) {
  switch (row.kind) {
    case "userInput":
      return <UserMessage row={row} />;
    case "assistantText":
      return <AssistantMessage text={row.text} state={row.state} />;
    case "reasoning":
      return (
        <ReasoningBlock
          text={row.text}
          state={row.state}
          durationMs={row.durationMs}
        />
      );
    case "toolCall":
      return <ToolCallRow row={row} />;
    case "timelineMarker":
      return <TimelineMarker row={row} />;
    case "unreadable":
      // 逐行降级：读不懂的行只影响它自己，不影响整份快照（ZCode 同规则）。
      return (
        <div className="rounded-lg border border-dashed border-[var(--color-border)] px-3 py-2 text-ui-xs text-[var(--color-foreground-subtlest)]">
          {t("chat.row.unreadable", { kind: row.sourceKind })}
        </div>
      );
    default:
      // turnHeader 是轮边界（ZCode conversationTurnRenderUnits 消费它，不画行），
      // 由时间线容器处理；这里返回 null 只是类型兜底。
      return null;
  }
}

function UserMessage({ row }: { row: ConversationRowOf<"userInput"> }) {
  // 附件在上、文本在下，右对齐（ZCode ConversationRowView 的 row attachments 块）。
  // 附件可以脱离文本发送：空文本时只画附件，不渲染空气泡。
  return (
    // data-row-id 是轮导航的滚动锚点（ZCode 同款 `[data-row-id]` 查询）；
    // 锚点挂在用户行而不是气泡内层，空文本只发附件的 query 也能被定位。
    <div className="flex justify-end" data-row-id={row.rowId}>
      <div className="flex max-w-full flex-col items-end gap-2">
        {row.attachments && row.attachments.length > 0 ? (
          <UserInputAttachments attachments={row.attachments} />
        ) : null}
        {row.text.length > 0 ? (
          <div className="flex max-w-full flex-col gap-2 rounded-xl rounded-tr-xs border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-ui-base leading-relaxed whitespace-pre-wrap break-words text-[var(--color-foreground)] select-text @min-[624px]/conversation:max-w-xl">
            {row.text}
          </div>
        ) : null}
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
    <div className="group/assistant-row flex w-full flex-col gap-1">
      {/* 终态由轮状态行（已停止/失败）和历史区呈现；ZCode 不在正文下重复
          渲染 interrupted/failed 标签，避免同一事实出现两次。 */}
      <MarkdownMessage text={text} streaming={state === "streaming"} />
    </div>
  );
}

/**
 * 助手正文操作行（ZCode `ConversationAssistantTextActions` 的 Vela 子集）：
 * 复制 + 消息时间，hover 显隐，挂在完成轮的最终正文下。
 * 点赞/点踩/fork/retry 依赖 entityId 与 feedback/fork 服务能力，Vela 没有，
 * 不放空按钮。
 */
export function AssistantTextActions({
  row,
}: {
  row: ConversationRowOf<"assistantText">;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const timeLabel = formatMessageTimeLabel(row.createdAt);
  return (
    <div className="flex items-center gap-1.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/text-actions:opacity-100">
      <button
        type="button"
        aria-label={t("chat.message.copy")}
        title={t("chat.message.copy")}
        className="inline-flex size-6 items-center justify-center rounded-lg text-[var(--color-foreground-subtlest)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
        onClick={() =>
          void navigator.clipboard.writeText(row.text).then(
            () => setCopied(true),
            () => undefined,
          )
        }
      >
        {copied ? (
          <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" strokeWidth={2} aria-hidden="true" />
        )}
      </button>
      {timeLabel ? (
        <span className="text-ui-caption text-[var(--color-foreground-subtlest)]">
          {timeLabel}
        </span>
      ) : null}
    </div>
  );
}

function ReasoningBlock({
  text,
  state,
  durationMs,
}: {
  text: string;
  state: ConversationRowOf<"reasoning">["state"];
  durationMs?: number;
}) {
  const [open, setOpen] = useState(false);
  const streaming = state === "streaming";
  const contentRef = useRef<HTMLDivElement>(null);
  const startedAtRef = useRef<number | null>(null);
  const [liveDurationSeconds, setLiveDurationSeconds] = useState<
    number | undefined
  >(undefined);

  // ZCode ReasoningTrigger：运行中且展开时按秒刷新耗时；收起时只显示
  // 扫光"正在思考"与末行摘要，不为隐藏内容保留每秒重渲染。
  useEffect(() => {
    if (!streaming) {
      startedAtRef.current = null;
      setLiveDurationSeconds(undefined);
      return;
    }
    if (startedAtRef.current === null) startedAtRef.current = Date.now();
    if (!open) return;
    const tick = () => {
      const startedAt = startedAtRef.current;
      if (startedAt === null) return;
      setLiveDurationSeconds(
        Math.max(1, Math.ceil((Date.now() - startedAt) / 1000)),
      );
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [streaming, open]);

  // 展开的思考内容随流式增长自动贴底；只有用户本来就在底部（距底 ≤2px）才跟随。
  // ZCode `useBottomFollowingScroll` 的阈值就是 ≤2px；用 64px 会把"向上滚一点
  // 想停住"的用户反复拽回底部。
  useEffect(() => {
    if (!open) return;
    const element = contentRef.current;
    if (!element) return;
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distance <= 2) element.scrollTop = element.scrollHeight;
  }, [text, open]);

  // ZCode：流式但一个字都还没有时整行不占位。
  if (streaming && text.length === 0) return null;

  const durationSeconds =
    durationMs !== undefined
      ? Math.max(1, Math.ceil(durationMs / 1000))
      : streaming
        ? liveDurationSeconds
        : undefined;
  // 收起态的流式摘要取最后一行非空文本，让用户知道它现在想到哪了。
  const streamingSummary = streaming && !open ? lastNonEmptyLine(text) : null;

  return (
    <div className="flex w-full min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="group/reasoning inline-flex max-w-full min-w-0 items-center gap-2 self-start text-left text-ui-base transition-colors"
      >
        <Brain
          className="size-4 shrink-0 text-[var(--color-foreground-subtle)] group-hover/reasoning:text-[var(--color-foreground)]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span
          className="shrink-0 whitespace-nowrap"
          data-reasoning-label="true"
        >
          {streaming && !open ? (
            <span className="animated-gradient-text font-normal text-[var(--color-foreground-subtle)]">
              {t("chat.reasoning.thinking")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-2">
              <span className="font-normal text-[var(--color-foreground-subtle)]">
                {t("chat.reasoning.thought")}
              </span>
              <span className="font-normal text-[var(--color-foreground-subtlest)]">
                {durationSeconds === undefined
                  ? t("chat.reasoning.durationFewSeconds")
                  : t("chat.reasoning.durationSeconds", {
                      seconds: String(durationSeconds),
                    })}
              </span>
            </span>
          )}
        </span>
        {streamingSummary ? (
          <ReasoningStreamingSummary text={streamingSummary} />
        ) : null}
        <ChevronRight
          className={cn(
            "size-4 shrink-0 text-[var(--color-foreground-subtlest)] transition-[transform,opacity] duration-200",
            open
              ? "rotate-90 opacity-100"
              : "rotate-0 opacity-0 group-hover/reasoning:opacity-100",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
      </button>

      <CollapsiblePanel open={open}>
        <div className="pt-3">
          <div
            ref={contentRef}
            data-reasoning-content="true"
            className="ml-2 max-h-60 overflow-auto border-l border-[var(--color-border)] pl-3.5 text-ui-base leading-relaxed whitespace-pre-wrap break-words text-[var(--color-foreground-subtlest)] select-text"
          >
            {text}
          </div>
        </div>
      </CollapsiblePanel>
    </div>
  );
}

const REASONING_SUMMARY_MASK =
  "linear-gradient(to right, transparent 0, black 16px, black calc(100% - 16px), transparent 100%)";

/**
 * 运行中收起态的末行摘要。
 *
 * ZCode `ReasoningTrigger` 在这里做两件事：内容超过一屏宽时加左右渐隐遮罩，
 * 并在每次增长后把单行视口滚到最右，让用户看到最新的 token 而不是固定前缀。
 */
function ReasoningStreamingSummary({ text }: { text: string }) {
  const viewportRef = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const sync = () => {
      const next = viewport.scrollWidth > viewport.clientWidth + 1;
      setOverflowing((previous) => (previous === next ? previous : next));
      viewport.scrollLeft = viewport.scrollWidth;
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [text]);

  const maskStyle: CSSProperties | undefined = overflowing
    ? {
        WebkitMaskImage: REASONING_SUMMARY_MASK,
        maskImage: REASONING_SUMMARY_MASK,
        WebkitMaskRepeat: "no-repeat",
        maskRepeat: "no-repeat",
        WebkitMaskSize: "100% 100%",
        maskSize: "100% 100%",
      }
    : undefined;

  return (
    <span
      ref={viewportRef}
      className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-[var(--color-foreground-subtlest)]"
      data-reasoning-streaming-line="true"
      aria-hidden="true"
      style={maskStyle}
    >
      <span className="inline-block min-w-max">{text}</span>
    </span>
  );
}

function lastNonEmptyLine(text: string): string | null {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? "";
    if (line.length > 0) return line;
  }
  return null;
}

/** turn 终态标记（上下文压缩）。 */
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
      <span>{label}</span>
      <span className="h-px flex-1 bg-[var(--color-border)]" />
    </div>
  );
}

type ToolRow = ConversationRowOf<"toolCall">;

function toolIcon(toolName: string) {
  switch (toolName) {
    case "Bash":
      return SquareTerminal;
    case "Read":
    case "Write":
    case "Edit":
      return FileText;
    case "Glob":
    case "Grep":
      return Search;
    default:
      return Wrench;
  }
}

function isRunningStatus(status: ToolRow["status"]): boolean {
  return (
    status === "inputStreaming" ||
    status === "pendingApproval" ||
    status === "running"
  );
}

/** 类别文案照 ZCode execute/read/edit/search renderer：进行时与完成时分开。 */
function toolKindLabel(row: ToolRow): string {
  const running = isRunningStatus(row.status);
  if (row.status === "cancelled") return t("chat.toolCall.status.cancelled");
  switch (row.toolName) {
    case "Bash":
      return running
        ? t("chat.toolCall.execute.running")
        : t("chat.toolCall.execute.ran");
    case "Read":
      return running
        ? t("chat.toolCall.read.reading")
        : t("chat.toolCall.read.read");
    case "Write":
    case "Edit":
      return running
        ? t("chat.toolCall.edit.writing")
        : t("chat.toolCall.edit.wrote");
    case "Glob":
    case "Grep":
      return running
        ? t("chat.toolCall.search.searching")
        : t("chat.toolCall.search.searched");
    default:
      return row.toolName;
  }
}

/** 工具摘要：Bash 优先 description（ZCode execute 同规则），其余取主参数。 */
/**
 * 运行中工具的耗时（ZCode 进度指示器的宿主化最小版：Vela 协议没有
 * `ToolProgress.fraction`，用 startedAt 秒级计时给用户"还在跑"的实时反馈；
 * 结束后的时长由轮状态行统一呈现，不在每行重复）。
 */
function ToolElapsedTime({ startedAt }: { startedAt: number | undefined }) {
  const [elapsedMs, setElapsedMs] = useState(0);
  useEffect(() => {
    if (startedAt === undefined) return;
    const tick = () => setElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  if (startedAt === undefined || elapsedMs < 1000) return null;
  return (
    <span className="shrink-0 font-mono text-ui-caption text-[var(--color-foreground-subtlest)] tabular-nums">
      {formatWorkDuration(elapsedMs)}
    </span>
  );
}

function summarizeToolInput(row: ToolRow): string {
  const input = row.input;
  if (typeof input === "object" && input !== null) {
    const record = input as Record<string, unknown>;
    if (row.toolName === "Bash" && typeof record.description === "string") {
      const description = record.description.trim();
      if (description.length > 0) return description;
    }
    for (const key of [
      "command",
      "file_path",
      "path",
      "pattern",
      "query",
      "url",
    ]) {
      const value = record[key];
      if (typeof value === "string" && value.trim().length > 0)
        return value.trim();
    }
  }
  if (row.inputText.trim().length > 0) return row.inputText.trim();
  return "";
}

/**
 * 工具/工具组的展开状态，按 toolCallId 跨挂载记忆。
 *
 * ZCode `ToolLayout` 的 `toolLayoutOpenState` 是模块级 Map：收起历史区、
 * 折叠工具组或切回会话时子项会被卸载，若只用组件内 state，用户展开过的
 * 工具会全部自动收起。这里照同一做法；key 用协议稳定的 toolCallId。
 */
const toolOpenState = new Map<string, boolean>();

function usePersistedToolOpen(
  key: string,
): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [open, setOpen] = useState(() => toolOpenState.get(key) ?? false);
  useEffect(() => {
    setOpen(toolOpenState.get(key) ?? false);
  }, [key]);
  useEffect(() => {
    if (open) toolOpenState.set(key, true);
    else toolOpenState.delete(key);
  }, [key, open]);
  return [open, setOpen];
}

export function ToolCallRow({ row }: { row: ToolRow }) {
  const [expanded, setExpanded] = usePersistedToolOpen(row.toolCallId);
  const Icon = toolIcon(row.toolName);
  const running = isRunningStatus(row.status);
  const failed = row.status === "error";
  const summary = summarizeToolInput(row);

  return (
    <div className="flex w-full min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="group/tool-summary flex min-w-0 max-w-full items-center gap-2 self-start text-left text-ui-base transition-colors"
      >
        <Icon
          data-tool-icon="true"
          className="size-4 shrink-0 text-[var(--color-foreground-subtle)] group-hover/tool-summary:text-[var(--color-foreground)]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span
          className={cn(
            "shrink-0 whitespace-nowrap font-normal",
            running && !failed
              ? "animated-gradient-text text-[var(--color-foreground-subtle)]"
              : failed
                ? "text-[var(--color-danger)]"
                : "text-[var(--color-foreground-subtle)]",
          )}
        >
          {toolKindLabel(row)}
        </span>
        {summary.length > 0 ? (
          <code className="min-w-0 max-w-full truncate font-sans text-[var(--color-foreground-subtlest)]">
            {summary}
          </code>
        ) : null}
        {running && !failed ? (
          <ToolElapsedTime startedAt={row.startedAt} />
        ) : null}
        {failed ? (
          <span className="shrink-0 text-ui-sm text-[var(--color-danger)]">
            {t("chat.toolCall.failed")}
          </span>
        ) : null}
        <ChevronRight
          className={cn(
            "size-4 shrink-0 text-[var(--color-foreground-subtlest)] transition-transform duration-200",
            expanded
              ? "rotate-90 opacity-100"
              : "rotate-0 opacity-0 group-hover/tool-summary:opacity-100",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
      </button>

      <CollapsiblePanel open={expanded}>
        <ToolDetails row={row} />
      </CollapsiblePanel>
    </div>
  );
}

function ToolDetails({ row }: { row: ToolRow }) {
  const command = readCommand(row);
  return (
    <div className="mt-2 mb-2 space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] px-4 py-3">
      {command.length > 0 ? (
        <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-ui-base leading-relaxed text-[var(--color-foreground)]">
          {command}
        </pre>
      ) : row.input !== undefined ? (
        <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-subtle)]">
          {JSON.stringify(row.input, null, 2)}
        </pre>
      ) : null}

      {row.output !== undefined ? (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-sm leading-relaxed text-[var(--color-foreground)]">
          {row.output.text}
        </pre>
      ) : null}

      {row.error !== undefined ? (
        <div className="flex flex-col gap-1">
          {/* code 与 message 分开：code 可复制可检索，message 只给人读。 */}
          <code className="font-mono text-ui-xs text-[var(--color-danger)]">
            {row.error.code}
          </code>
          {row.error.message ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-subtle)]">
              {row.error.message}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function readCommand(row: ToolRow): string {
  if (typeof row.input !== "object" || row.input === null) return "";
  const record = row.input as Record<string, unknown>;
  const value = record.command;
  return typeof value === "string" ? value.trim() : "";
}

type ToolCategory = "explore" | "run" | "change";

function toolCategory(toolName: string): ToolCategory {
  switch (toolName) {
    case "Bash":
      return "run";
    case "Write":
    case "Edit":
      return "change";
    default:
      return "explore";
  }
}

/**
 * 连续工具调用的折叠摘要，对齐 ZCode `formatAssistantSummaryStatistics`：
 * 类别计数 + 中文逗号连接；修改类按去重后的文件路径计数。
 */
function formatToolGroupStatistics(rows: ToolRow[]): string {
  let explore = 0;
  let run = 0;
  let unresolved = 0;
  const files = new Set<string>();
  let running = false;

  for (const row of rows) {
    if (isRunningStatus(row.status)) running = true;
    const category = toolCategory(row.toolName);
    if (category === "explore") explore += 1;
    if (category === "run") run += 1;
    if (category === "change") {
      const path = readToolPath(row);
      if (path.length > 0) files.add(path);
      else unresolved += 1;
    }
  }

  const suffix = running ? "" : "completed.";
  const parts = (
    [
      ["explore", explore],
      ["run", run],
      ["change", files.size],
      ["unresolved", unresolved],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([category, count]) =>
      t(
        `chat.summaryGroup.${category}.${suffix}${count === 1 ? "one" : "other"}` as MessageId,
        {
          count: String(count),
        },
      ),
    );

  return (
    parts.join(t("chat.summaryGroup.separator")) ||
    t("chat.summaryGroup.reasoning")
  );
}

function readToolPath(row: ToolRow): string {
  if (typeof row.input !== "object" || row.input === null) return "";
  const record = row.input as Record<string, unknown>;
  const value = record.file_path ?? record.path;
  return typeof value === "string" ? value.trim() : "";
}

/** 组成员行（ZCode `groupConsecutiveAssistantSummaries`）：reasoning 与可归类工具。 */
export type ToolGroupRowItem =
  | ConversationRowOf<"toolCall">
  | ConversationRowOf<"reasoning">;

export function ToolGroupRow({ rows }: { rows: ToolGroupRowItem[] }) {
  const first = rows[0];
  const [open, setOpen] = usePersistedToolOpen(
    first ? `group:${first.rowId}` : "group:empty",
  );
  const scroll = useBottomFollowingScroll(open, rows);
  // 组图标 = 组首行的代表图标；纯思考组用 Brain（ZCode reasoning 组同语义）。
  const Icon = first
    ? first.kind === "reasoning"
      ? Brain
      : toolIcon(first.toolName)
    : Wrench;
  const statistics = formatToolGroupStatistics(
    rows.filter((row): row is ToolRow => row.kind === "toolCall"),
  );
  const running = rows.some(
    (row) => row.kind === "toolCall" && isRunningStatus(row.status),
  );

  return (
    <div className="flex w-full min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="group/tool-summary flex w-fit max-w-full min-w-0 items-center gap-2 text-left text-ui-base"
      >
        <Icon
          data-tool-icon="true"
          className="size-4 shrink-0 text-[var(--color-foreground-subtle)] group-hover/tool-summary:text-[var(--color-foreground)]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <span
          className={cn(
            "min-w-0 truncate text-[var(--color-foreground-subtle)]",
            running && "animated-gradient-text",
          )}
          title={statistics}
        >
          {statistics}
        </span>
        <ChevronRight
          className={cn(
            "size-4 shrink-0 text-[var(--color-foreground-subtlest)] opacity-0 transition-transform duration-200 group-hover/tool-summary:opacity-100",
            open && "rotate-90 opacity-100",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
      </button>

      <CollapsiblePanel open={open}>
        {/* 分组内容照 ZCode ConsecutiveSummaryGroup：左侧导线 + gap-1，
            子项不再重复图标与思考导线。展开上限 16lh + 30 spacing，
            超出后在组内滚动；否则 20 条工具会把整轮撑到无限高。
            贴底跟随与滚动遮罩照 ZCode useBottomFollowingScroll/scrollMask。 */}
        <div
          ref={scroll.scrollRef}
          onScroll={scroll.onScroll}
          style={scroll.maskStyle}
          data-scroll-mask={scroll.maskData}
          className="relative mt-2 ml-2 flex max-h-[calc(16lh+30*var(--spacing))] flex-col gap-1 overflow-y-auto pl-4 before:absolute before:inset-y-0 before:left-0 before:border-l before:border-[var(--color-border)] [&_[data-reasoning-content]]:ml-0 [&_[data-reasoning-content]]:border-l-0 [&_[data-reasoning-content]]:pl-0 [&_[data-tool-icon]]:hidden"
        >
          <div ref={scroll.contentRef} className="flex flex-col gap-1">
            {rows.map((row) =>
              row.kind === "toolCall" ? (
                <ToolCallRow key={row.rowId} row={row} />
              ) : (
                // 思考行进组后去掉自己的导线与缩进（data-reasoning-content 覆盖已就位）。
                <ConversationRowView key={row.rowId} row={row} />
              ),
            )}
          </div>
        </div>
      </CollapsiblePanel>
    </div>
  );
}

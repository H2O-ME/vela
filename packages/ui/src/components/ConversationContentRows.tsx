import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Archive, Brain, Check, ChevronRight, Copy } from "lucide-react";
import type { ConversationRowOf } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { formatMessageTimeLabel } from "../lib/messageTimeLabel.js";
import { t } from "../i18n/messages.js";
import { CollapsiblePanel } from "./ui/collapsible.js";
import { MarkdownMessage } from "./MarkdownMessage.js";
import { UserInputAttachments } from "./UserInputAttachments.js";
import { WorkflowAgentFace } from "./workflow/WorkflowAgentFace.js";

/**
 * 对话流的内容行（用户气泡 / 助手正文 / 思考 / 时间线标记）。
 *
 * 从 ConversationRows 拆出（行数上限）：工具行与内容行互不依赖，
 * 拆开后工具组仍可直接复用思考行，不需要环形导入。
 */

export function UserMessage({ row }: { row: ConversationRowOf<"userInput"> }) {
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

/**
 * 后台结果轮的输入行（ZCode `ConversationBackgroundResultWork` 的 Vela 子集）。
 *
 * `backgroundResult` 轮的 userInput 不是用户写的消息，是子代理完成的
 * `<task-notification>` XML——直接渲染成右对齐气泡会让人以为是自己发的。
 * 这里改为中性卡片：标题 + `<summary>` 原文 + 可展开的完整通知（模型可见原文）。
 *
 * 与 ZCode 的偏离：ZCode 的标题来自 `header.originMeta.title`（结构化字段），
 * Vela 的 turnHeader 还没有 originMeta，标题从通知 XML 的 `<summary>` 取。
 */
export function BackgroundResultMessage({
  row,
}: {
  row: ConversationRowOf<"userInput">;
}) {
  const [expanded, setExpanded] = useState(false);
  const summary = row.text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim();
  const taskId = row.text.match(/<task-id>([\s\S]*?)<\/task-id>/)?.[1]?.trim();
  return (
    <div
      className="flex min-w-0 max-w-full flex-col gap-1 rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] px-4 py-3 text-ui-base"
      data-row-id={row.rowId}
      data-background-result=""
    >
      <div className="flex min-w-0 items-center gap-2">
        {/* 身份头像：子代理的结果卡不带头像时，与普通助手消息难以区分
            （ZCode 后台结果卡同样用身份头像区分来源）。 */}
        <WorkflowAgentFace
          avatarIndex={undefined}
          name={taskId ?? "general-purpose"}
          state="content"
          idle
          className="size-4 min-h-4! min-w-4!"
        />
        <span className="shrink-0 font-medium text-[var(--color-foreground)]">
          {t("chat.backgroundResult.title")}
        </span>
        {taskId ? (
          <code className="min-w-0 truncate font-mono text-ui-sm text-[var(--color-foreground-subtlest)]">
            {taskId}
          </code>
        ) : null}
      </div>
      {summary ? (
        <div className="text-[var(--color-foreground-subtle)]">{summary}</div>
      ) : null}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-fit items-center gap-1 text-ui-sm text-[var(--color-foreground-subtlest)] transition-colors hover:text-[var(--color-foreground)]"
      >
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-200",
            expanded ? "rotate-90" : "rotate-0",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
        {t("chat.toolCall.output")}
      </button>
      <CollapsiblePanel open={expanded}>
        <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-subtle)]">
          {row.text}
        </pre>
      </CollapsiblePanel>
    </div>
  );
}

export function AssistantMessage({
  text,
  state,
}: {
  text: string;
  state: ConversationRowOf<"assistantText">["state"];
}) {
  // provider 会单独流出只有换行的 text part；行存在但没有内容，
  // 渲染空 DOM 会占住工作项节奏（原因与过滤规则见
  // lib/conversationRowVisibility.ts）。
  if (text.trim().length === 0) return null;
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

export function ReasoningBlock({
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

/** 工具组里复用的思考行：组内不需要再包一层 dispatch。 */
export function ReasoningRowView({
  row,
}: {
  row: ConversationRowOf<"reasoning">;
}) {
  return (
    <ReasoningBlock
      text={row.text}
      state={row.state}
      durationMs={row.durationMs}
    />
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
export function TimelineMarker({
  row,
}: {
  row: ConversationRowOf<"timelineMarker">;
}) {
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
    // 视觉照 ZCode MarkerDividerRow：两侧细线（bg-border/50）+ 居中图标与文案，
    // running 态隐藏图标、文案流光 + font-medium。
    <div className="flex w-full items-center gap-3 py-2 text-ui-base text-[var(--color-foreground-subtle)]">
      <span aria-hidden="true" className="h-px min-w-8 flex-1 bg-border/50" />
      <span className="inline-flex min-w-0 shrink items-center justify-center gap-1.5 text-center leading-5">
        {marker.status === "running" ? null : (
          <Archive
            aria-hidden="true"
            className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
          />
        )}
        <span
          className={cn(
            "min-w-0 break-words",
            marker.status === "running" && "animated-gradient-text font-medium",
          )}
        >
          {label}
        </span>
      </span>
      <span aria-hidden="true" className="h-px min-w-8 flex-1 bg-border/50" />
    </div>
  );
}

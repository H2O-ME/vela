import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Archive,
  Bot,
  Brain,
  Check,
  ChevronRight,
  Copy,
  WandSparkles,
} from "lucide-react";
import type { ConversationRowOf } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { formatMessageTimeLabel } from "../lib/messageTimeLabel.js";
import { useSecondClock } from "../lib/secondClock.js";
import { useBottomFollowingScroll } from "../lib/scrollMask.js";
import { usePersistedToolOpen } from "../lib/usePersistedToolOpen.js";
import {
  formatSkillMentionDisplayLabel,
  mentionTextParts,
} from "../lib/mentionMarkdown.js";
import { commandMentionIcon, MENTION_CHIP_CLASS, mentionChipClassName } from "../lib/mentionChip.js";
import { FileDisplayInline } from "../lib/fileDisplay.js";
import { t } from "../i18n/messages.js";
import { CollapsiblePanel } from "./ui/collapsible.js";
import { MarkdownMessage } from "./MarkdownMessage.js";
import { UserInputAttachments } from "./UserInputAttachments.js";
import { UserInputBody } from "./UserInputBody.js";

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
    <div className="flex w-full min-w-0 flex-col items-end gap-2" data-user-message="" data-row-id={row.rowId}>
      {row.attachments && row.attachments.length > 0 ? (
        <UserInputAttachments attachments={row.attachments} />
      ) : null}
      {row.text.length > 0 ? (
        <div className="flex min-w-0 max-w-full flex-col gap-2 rounded-2xl rounded-tr-md border border-border bg-surface px-4 py-2.5 text-ui-base leading-relaxed whitespace-pre-wrap text-foreground select-text [overflow-wrap:anywhere] @min-[624px]/conversation:max-w-xl">
          <UserInputBody contentText={row.text} rowId={row.rowId}>
            <UserMessageText text={row.text} />
          </UserInputBody>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 用户正文的 mention 芯片渲染（照 ZCode `mentionChip` + `parseMentionMarkdown`）。
 *
 * 气泡文本按链接型/内联 token 解析为 part：文件/目录/技能/命令各用语义色
 * 芯片，其余原文。无结构时退回整段纯文本（`mentionTextParts` 单 part）。
 * 芯片基类照 ZCode `PROMPT_MENTION_BASE_CLASS_NAME`（inline-flex、align-top
 * 与行盒顶部对齐、font-medium），前景色按类别取 `-foreground` token 变体。
 */
function UserMessageText({ text }: { text: string }) {
  const parts = mentionTextParts(text);
  if (parts.length === 1 && parts[0]?.type === "text") return <>{text}</>;
  return (
    <>
      {parts.map((part, index) => {
        if (part.type === "text") {
          return <span key={index}>{part.text}</span>;
        }
        if (part.type === "file" || part.type === "directory") {
          return (
            <span
              key={index}
              data-mention-chip={part.type}
              className={cn("mx-0.5 max-w-full", MENTION_CHIP_CLASS, mentionChipClassName(part))}
            >
              <FileDisplayInline
                path={part.label}
                options={{
                  className:
                    "inline-flex min-w-0 max-w-full items-center gap-1 align-middle",
                  iconSize: 16,
                  kind: part.type === "directory" ? "directory" : "file",
                  fileNameClassName:
                    "truncate text-ui-base leading-[inherit] font-medium text-current",
                }}
              />
            </span>
          );
        }
        if (part.type === "skill") {
          return (
            <span
              key={index}
              data-mention-chip={part.type}
              className={cn("mx-0.5 max-w-full", MENTION_CHIP_CLASS, mentionChipClassName(part))}
            >
              <WandSparkles aria-hidden="true" className="size-4 shrink-0" />
              {formatSkillMentionDisplayLabel(part.label)}
            </span>
          );
        }
        if (part.type === "mention") {
          return (
            <span
              key={index}
              data-mention-chip={part.type}
              className={cn("mx-0.5 max-w-full", MENTION_CHIP_CLASS, mentionChipClassName(part))}
            >
              <Bot
                aria-hidden="true"
                className="size-4 shrink-0"
                strokeWidth={1.5}
              />
              {part.label}
            </span>
          );
        }
        const CommandIcon = commandMentionIcon(part.label);
        return (
          <span
            key={index}
            data-mention-chip={part.type}
            // 照 ZCode V4UserInputMention：命令 chip 带 mx-0.5 外边距，
            // 文本只显示命令名（capitalize 变体类渲染为 Goal/Compact），
            // 不带斜杠——斜杠回显会把控制语法暴露在用户气泡里。
            className={cn("mx-0.5 max-w-full", MENTION_CHIP_CLASS, mentionChipClassName(part))}
          >
            <CommandIcon aria-hidden="true" className="size-4 shrink-0" />
            {part.label.replace(/^\/+/, "")}
          </span>
        );
      })}
    </>
  );
}

/**
 * 后台结果轮的输入行（照 ZCode `ConversationBackgroundResultWork` 的可见语言）。
 *
 * `backgroundResult` 轮的 userInput 不是用户写的消息，是子代理完成的
 * `<task-notification>` XML——ZCode 不把它渲染成任何卡片或气泡，只在轮内留
 * 一行淡色标题（`originMeta.title`，即派发时的任务描述），正文继续走正常的
 * 助手段落。Vela 的 turnHeader 还没有 originMeta，这里从通知的 `<summary>`
 * （`Agent "任务描述" finished`）还原同一个标题。
 *
 * 修复依据：ZCode `conversation-message-projection-policy.ts` 把这段通知文本
 * 判为 providerContextOnly（只喂模型、不进 UI），`parseZCodeBackgroundTaskNotifications`
 * 只把标签拆成结构化字段，E2E 也断言时间线不得出现 `<task-notification>`。
 * 之前自造的「后台任务结果」卡片（头像 + taskId + XML 展开）不在 ZCode 的
 * 呈现里，已删除，避免同一事实出现两套 UI。
 */
export function BackgroundResultMessage({
  row,
}: {
  row: ConversationRowOf<"userInput">;
}) {
  const summary = row.text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim();
  // summary 的固定形状是 `Agent "<description>" finished|failed|...`；
  // 取不到引号部分时退回整句，至少不把这一轮变成没有来源的空白。
  const title = summary?.match(/^Agent "(.*?)"/)?.[1]?.trim() || summary;
  if (!title) return null;
  return (
    <div
      className="flex w-full"
      data-row-id={row.rowId}
      data-background-result=""
    >
      <div className="min-w-0 whitespace-pre-wrap break-words text-left text-ui-base text-[var(--color-foreground-subtle)]">
        {title}
      </div>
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
  // 空白片段不占位，长回复只需找到第一个可见字符。
  if (!/\S/u.test(text)) return null;
  return (
    <div data-assistant-text="" className="group/assistant-row flex w-full min-w-0 flex-col gap-1">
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
  copyText,
}: {
  row: ConversationRowOf<"assistantText">;
  /** 整轮可见正文的拼接（ZCode resolveAssistantCopyText）；缺字段时回退本行。 */
  copyText?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const timeLabel = formatMessageTimeLabel(row.createdAt);
  return (
    <div className="flex w-fit items-center gap-1 opacity-0 transition-opacity duration-100 focus-within:opacity-100 group-hover/assistant-turn:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none">
      <button
        type="button"
        aria-label={t("chat.message.copy")}
        title={t("chat.message.copy")}
        className="inline-flex size-6 items-center justify-center rounded-lg text-[var(--color-foreground-subtlest)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
        onClick={() =>
          void navigator.clipboard.writeText(copyText ?? row.text).then(
            () => setCopied(true),
            () => undefined,
          )
        }
      >
        {copied ? (
          <Check className="size-3.5 text-success" strokeWidth={2} aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" strokeWidth={2} aria-hidden="true" />
        )}
      </button>
      {timeLabel ? (
        <span className="select-none text-ui-sm text-foreground-subtlest">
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
  startedAt,
  rowKey,
}: {
  text: string;
  state: ConversationRowOf<"reasoning">["state"];
  durationMs?: number;
  startedAt: number;
  rowKey: string;
}) {
  const [open, setOpen] = usePersistedToolOpen(rowKey);
  const streaming = state === "streaming";
  const secondNow = useSecondClock(streaming && open);
  const liveDurationSeconds = Math.max(1, Math.ceil((secondNow - startedAt) / 1000));
  // 在新内容写入前记住跟随意图。一次追加多行也能跟上，手动上翻后停在原处。
  const scroll = useBottomFollowingScroll(open && streaming);

  // ZCode：流式但一个字都还没有时整行不占位。
  if (streaming && text.length === 0) return null;

  const durationSeconds =
    durationMs !== undefined
      ? Math.max(1, Math.ceil(durationMs / 1000))
      : streaming
        ? liveDurationSeconds
        : undefined;
  // 收起态只显示最后一行，保持固定行高。
  const streamingSummary = streaming && !open ? lastNonEmptyLine(text) : null;

  return (
    <div className="flex w-full min-w-0 flex-col" data-reasoning-block="">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="summary-hover-text group/reasoning inline-flex max-w-full min-w-0 cursor-pointer items-center gap-2 self-start text-left text-ui-base"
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
            "size-4 shrink-0 text-foreground-subtlest opacity-0 transition-[transform,opacity] duration-150 group-hover/reasoning:opacity-100 group-focus-visible/reasoning:opacity-100 motion-reduce:transition-none",
            open && "rotate-90 opacity-100",
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
      </button>

      <CollapsiblePanel open={open} stableLayout>
        <div className="pt-3">
          <div
            ref={scroll.scrollRef}
            onScroll={streaming ? scroll.onScroll : undefined}
            style={streaming ? scroll.maskStyle : undefined}
            data-reasoning-content="true"
            className="ml-2 max-h-[min(15rem,36dvh)] overflow-y-auto overscroll-contain border-l border-border pl-3.5 pr-2 text-ui-base leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground-subtle select-text"
          >
            <div ref={scroll.contentRef}>{text}</div>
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
      startedAt={row.createdAt}
      rowKey={`reasoning:${row.turnId}:${row.rowId}`}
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
  // 只观察摘要和可用宽度；溢出判定随内容/视口尺寸同步更新，空内容时清零。
  useEffect(() => {
    const viewport = viewportRef.current;
    const content = viewport?.firstElementChild;
    if (!viewport || !content) return;
    const observer = new ResizeObserver(() => {
      setOverflowing(content.clientWidth > viewport.clientWidth + 1);
    });
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  // 每次流入新 token 后把单行视口滚到最右；内容缩短时 scrollLeft 自动夹紧。
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.scrollLeft = viewport.scrollWidth;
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

  if (!text) return null;

  return (
    <span
      ref={viewportRef}
      className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden whitespace-nowrap text-foreground-subtlest [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-reasoning-streaming-line="true"
      aria-hidden="true"
      style={maskStyle}
    >
      <span className="inline-block min-w-max">{text}</span>
    </span>
  );
}

function lastNonEmptyLine(text: string): string | null {
  const value = text.trimEnd();
  if (!value) return null;
  const start = Math.max(value.lastIndexOf("\n"), value.lastIndexOf("\r")) + 1;
  return value.slice(Math.max(start, value.length - 512)).trimStart();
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

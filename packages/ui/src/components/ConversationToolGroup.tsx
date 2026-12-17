import { memo } from "react";
import { Brain, ChevronRight, Wrench } from "lucide-react";
import type { ConversationRowOf } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "../lib/fileDisplay.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { useBottomFollowingScroll } from "../lib/scrollMask.js";
import { isWorkItemOpen } from "../lib/usePersistedToolOpen.js";
import { t, type MessageId } from "../i18n/messages.js";
import { CollapsiblePanel } from "./ui/collapsible.js";
import {
  ToolCallRow,
  summarizeToolInput,
  toolIcon,
  toolKindLabel,
  usePersistedToolOpen,
} from "./ConversationRows.js";
import { ReasoningRowView } from "./ConversationContentRows.js";
import { isRunningStatus, type ToolRow } from "./toolRowShared.js";

/**
 * 连续工具调用组（从 ConversationRows 拆出 —— 单文件超出架构 600 行上限；
 * 组头统计/收起态文件 chip/尾组翻滚摘要/组内容渲染都归这里）。
 *
 * 对照 ZCode：
 * - `formatAssistantSummaryStatistics`：类别计数 + 中文逗号连接；
 * - `CollapsedChangeSummary`：收起且组内全是改动类工具时直接列文件名 chip；
 * - `QueuedSummaryContent`：尾组在运行间隙翻滚显示当前动作摘要；
 * - `ConsecutiveSummaryGroup`：组头 + 折叠内容（左侧导线、组内滚动、贴底跟随）。
 */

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

function readToolPath(row: ToolRow): string {
  if (typeof row.input !== "object" || row.input === null) return "";
  const record = row.input as Record<string, unknown>;
  const value = record.file_path ?? record.path;
  return typeof value === "string" ? value.trim() : "";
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

/**
 * 收起态的文件变更 chip（照 ZCode `getAssistantSummaryChangeFiles` 的判定）：
 * 组内**全部**是改动类工具且有路径时才返回，任一非改动工具即放弃（改回统计文案）。
 * 文件名去重后按出现顺序排列。
 */
function collectChangeFiles(rows: ToolGroupRowItem[]): string[] | null {
  const toolRows = rows.filter((row): row is ToolRow => row.kind === "toolCall");
  if (toolRows.length === 0) return null;
  const files: string[] = [];
  for (const row of toolRows) {
    if (toolCategory(row.toolName) !== "change") return null;
    const path = readToolPath(row);
    if (path.length > 0 && !files.includes(path)) files.push(path);
  }
  return files.length > 0 ? files : null;
}

/** 收起态单枚文件 chip（照 ZCode `renderFileChip` 的只读分支：图标 + 文件名）。 */
function ChangeFileChip({ path }: { path: string }) {
  const descriptor = resolveFileDisplayDescriptor(path);
  return (
    <span
      className="inline-flex min-w-0 max-w-40 items-center gap-1.5 text-[var(--color-foreground)]"
      title={path}
    >
      <FileDisplayIcon
        src={descriptor.fileIconSrc}
        size={16}
        className="size-4 shrink-0"
      />
      <span className="min-w-0 truncate">{descriptor.fileName}</span>
    </span>
  );
}

/**
 * 组头「翻滚摘要」的单行预览文本（照 ZCode `QueuedSummaryContent` 的
 * primaryText 形态）：运行中的尾组在工具间隙显示「正在读取 xxx」这类
 * 当前动作摘要，而不是反复跳动的统计数字。
 */
export function toolRowPreviewText(row: ToolGroupRowItem): string {
  if (row.kind === "reasoning") return t("chat.summaryGroup.reasoning");
  const kind = toolKindLabel(row);
  const summary = summarizeToolInput(row);
  return summary.length > 0 ? `${kind} ${summary}` : kind;
}

/** 组成员行（ZCode `groupConsecutiveAssistantSummaries`）：reasoning 与可归类工具。 */
export type ToolGroupRowItem =
  | ConversationRowOf<"toolCall">
  | ConversationRowOf<"reasoning">;

export const ToolGroupRow = memo(
  function ToolGroupRow({
    rows,
    groupRunning = false,
    onOpenChildSession,
  }: {
    rows: ToolGroupRowItem[];
    /**
     * 本组是运行中轮的尾组（照 ZCode `SummaryGroupBoundaryContext`：
     * `boundary.taskRunning && boundary.tailRowId === lastRowId`）。
     * 尾组在「无活动项」的间隙显示翻滚摘要；结构闭合后切回统计文案。
     */
    groupRunning?: boolean;
    onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
  }) {
    const first = rows[0];
    const [open, setOpen] = usePersistedToolOpen(
      first ? `group:${first.turnId}:${first.rowId}` : "group:empty",
      first?.kind === "reasoning" && isWorkItemOpen(`reasoning:${first.turnId}:${first.rowId}`),
    );
    const scroll = useBottomFollowingScroll(open);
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
    // 活动项（ZCode `getActiveAssistantSummaryItem`）：流式思考或运行中工具。
    // 尾组「有活动项」时显示统计 + 扫光文字；只有间隙（无活动项）才翻滚预览。
    const hasActiveItem = rows.some((row) =>
      row.kind === "reasoning"
        ? row.state === "streaming"
        : isRunningStatus(row.status),
    );
    const showRollingPreview = groupRunning && !hasActiveItem && !open;
    const previewRow = rows.at(-1);
    // 收起态且组内全是改动类工具：直接列文件名 chip（ZCode CollapsedChangeSummary）。
    const collapsedChangeFiles = !open ? collectChangeFiles(rows) : null;
    // 只有单个文件时用「修改」+ 文件名（ZCode 同：单文件不加计数，改列 chip）。
    const collapsedChangeLabel =
      collapsedChangeFiles && collapsedChangeFiles.length === 1
        ? null
        : t(
            running
              ? "chat.summaryGroup.change.label"
              : "chat.summaryGroup.change.completed.label",
          );

    return (
      <div className="flex w-full min-w-0 flex-col">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          data-summary-group-trigger=""
          className="summary-hover-text group/tool-summary flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-2 text-left text-ui-base"
        >
          <Icon
            data-tool-icon="true"
            className="size-4 shrink-0 text-[var(--color-foreground-subtle)] group-hover/tool-summary:text-[var(--color-foreground)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          {collapsedChangeFiles ? (
            // 收起 + 纯改动组：label（多文件时）+ 文件名 chip + 溢出计数。
            <span
              className="flex min-w-0 max-w-full items-center gap-2 text-[var(--color-foreground-subtle)]"
              title={statistics}
            >
              {collapsedChangeLabel ? (
                <span className="shrink-0">{collapsedChangeLabel}</span>
              ) : null}
              <span className="inline-flex min-w-0 items-center gap-2">
                {collapsedChangeFiles.slice(0, 2).map((path) => (
                  <ChangeFileChip key={path} path={path} />
                ))}
                {collapsedChangeFiles.length > 2 ? (
                  <span className="shrink-0 text-[var(--color-foreground-subtle)]">
                    +{collapsedChangeFiles.length - 2}
                  </span>
                ) : null}
              </span>
            </span>
          ) : showRollingPreview && previewRow ? (
            // 翻滚预览：按当前行 key 重挂载播放上滑淡入（ZCode QueuedSummaryContent
            // 的队列动画降级为 CSS 进入动画；文本仍是当前动作摘要）。
            <span
              key={previewRow.rowId}
              className="queued-summary-in min-w-0 truncate text-[var(--color-foreground-subtle)]"
              title={statistics}
            >
              {toolRowPreviewText(previewRow)}
            </span>
          ) : (
            <span
              className={cn(
                "min-w-0 truncate text-[var(--color-foreground-subtle)]",
                running && "animated-gradient-text",
              )}
              title={statistics}
            >
              {statistics}
            </span>
          )}
          <ChevronRight
            className={cn(
              "size-4 shrink-0 text-[var(--color-foreground-subtlest)] opacity-0 transition-transform duration-200 group-hover/tool-summary:opacity-100",
              open && "rotate-90 opacity-100",
            )}
            strokeWidth={2}
            aria-hidden="true"
          />
        </button>

        <CollapsiblePanel open={open} stableLayout>
          {/* 分组内容照 ZCode ConsecutiveSummaryGroup：左侧导线 + gap-2，
            子项不再重复图标与思考导线。展开上限 16lh + 30 spacing，
            超出后在组内滚动；否则 20 条工具会把整轮撑到无限高。
            贴底跟随与滚动遮罩照 ZCode useBottomFollowingScroll/scrollMask。 */}
          <div
            ref={scroll.scrollRef}
            onScroll={scroll.onScroll}
            style={scroll.maskStyle}
            data-scroll-mask={scroll.maskData}
            className="relative mt-2 ml-2 flex max-h-[calc(16lh+30*var(--spacing))] flex-col gap-2 overflow-y-auto overscroll-contain pl-4 before:absolute before:inset-y-0 before:left-0 before:border-l before:border-[var(--color-border)] [&_[data-reasoning-content]]:ml-0 [&_[data-reasoning-content]]:border-l-0 [&_[data-reasoning-content]]:pl-0 [&_[data-tool-icon]]:hidden"
          >
            <div ref={scroll.contentRef} data-conversation-work-items="group" className="flex min-w-0 shrink-0 flex-col gap-1">
              {rows.map((row) =>
                row.kind === "toolCall" ? (
                  <ToolCallRow
                    key={row.rowId}
                    row={row}
                    onOpenChildSession={onOpenChildSession}
                  />
                ) : (
                  // 思考行进组后去掉自己的导线与缩进（data-reasoning-content 覆盖已就位）。
                  <ReasoningRowView key={row.rowId} row={row} />
                ),
              )}
            </div>
          </div>
        </CollapsiblePanel>
      </div>
    );
  },
  (prev, next) =>
    // 组数组每次分组都是新数组：逐项比对行引用（ZCode memo 边界同语义）。
    prev.rows.length === next.rows.length &&
    prev.rows.every((row, index) => row === next.rows[index]) &&
    // 尾组边界切换（运行结束/新尾组出现）必须刷新组头形态，否则翻滚预览会残留。
    prev.groupRunning === next.groupRunning &&
    // 回调由 Workbench 的 useCallback 稳定，引用变化即真实变化。
    prev.onOpenChildSession === next.onOpenChildSession,
);

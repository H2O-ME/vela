import {
  memo,
  useEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Brain,
  ChevronRight,
  FileText,
  Globe,
  Search,
  SquareTerminal,
  WandSparkles,
  Wrench,
} from "lucide-react";
import {
  isSubagentDispatchToolName,
  type ConversationRow,
  type ConversationRowOf,
} from "@vela/shared";
import { cn } from "../lib/cn.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";
import { useBottomFollowingScroll } from "../lib/scrollMask.js";
import { t, type MessageId } from "../i18n/messages.js";
import { CollapsiblePanel } from "./ui/collapsible.js";
import {
  SubagentRowStandalone,
  SubagentToolCallRow,
} from "./SubagentToolCallRow.js";
import {
  ToolCallProgressIndicator,
  ToolElapsedTime,
  isRunningStatus,
  type ToolRow,
} from "./toolRowShared.js";
import {
  AssistantMessage,
  ReasoningBlock,
  ReasoningRowView,
  TimelineMarker,
  UserMessage,
} from "./ConversationContentRows.js";

/**
 * 主对话流的行渲染（工具行 + 分发器）。
 *
 * 对照 ZCode：
 * - `ToolCallBlocks/renderers/execute.tsx` + `ToolSummaryRow.tsx`：工具调用是
 *   一行扁平摘要（图标 + 类别 + 内容 + hover 箭头），不是带边框的卡片。
 * - 用户气泡 / 助手正文 / 思考 / 时间线标记拆在 `ConversationContentRows.tsx`
 *   （行数上限）；这里只保留工具行、工具组与按 kind 的分发。
 */

export {
  AssistantTextActions,
  BackgroundResultMessage,
} from "./ConversationContentRows.js";

/**
 * 行分发器（ZCode `ConversationRowView = memo(...)` 同款 memo 边界）。
 * store 的行对象不可变更新：未被 delta 触及的行保持引用稳定，
 * memo 后流式帧只重渲被触碰的那一行。
 */
export const ConversationRowView = memo(function ConversationRowView({
  row,
  onOpenChildSession,
  subagentRow,
}: {
  row: ConversationRow;
  /** Agent/Task 行"在侧边面板查看"入口（ZCode agentSummaryAction 同职责）。 */
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
  /** 配对的 subagent 行（ZCode agentToolCall item 同职责）；仅 Agent 工具行有。 */
  subagentRow?: ConversationRowOf<"subagent">;
}) {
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
      return (
        <ToolCallRow
          row={row}
          onOpenChildSession={onOpenChildSession}
          subagentRow={subagentRow}
        />
      );
    case "timelineMarker":
      return <TimelineMarker row={row} />;
    // 孤立 subagent 行（未配对到 Agent 工具行的历史数据）：照 ZCode 只给
    // 一行兜底摘要，不再生成第二套头像行与下钻入口。
    case "subagent":
      return <SubagentRowStandalone row={row} />;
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
});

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
    // Skill 用魔杖（ZCode `skill.tsx` 的 `SKILL_TOOL_ICON`），
    // 与通用扳手区分开——技能是"调用一段能力"，不是"修一个东西"。
    case "Skill":
      return WandSparkles;
    case "WebFetch":
      return Globe;
    default:
      return Wrench;
  }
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
    // 技能与网页抓取在 ZCode 里也是独立 renderer；这里至少让类别文案说人话，
    // 不再把原始 toolName 直接摊给用户。
    case "Skill":
      return running
        ? t("chat.toolCall.skill.running")
        : t("chat.toolCall.skill.ran");
    case "WebFetch":
      return running
        ? t("chat.toolCall.webFetch.fetching")
        : t("chat.toolCall.webFetch.fetched");
    default:
      return row.toolName;
  }
}

function summarizeToolInput(row: ToolRow): string {
  const input = row.input;
  if (typeof input === "object" && input !== null) {
    const record = input as Record<string, unknown>;
    // Agent/Task 的摘要就是调用方的任务描述（ZCode Agent 行 primaryText
    // 取 input.description），不是 prompt 全文。
    if (
      isSubagentDispatchToolName(row.toolName) &&
      typeof record.description === "string"
    ) {
      const description = record.description.trim();
      if (description.length > 0) return description;
    }
    // Skill 的摘要优先取技能名（ZCode `skill.tsx` 的 `getSkillName`），
    // 取不到再退回参数文本。
    if (row.toolName === "Skill") {
      for (const key of ["skill", "name"]) {
        const value = record[key];
        if (typeof value === "string" && value.trim().length > 0) {
          return value.trim();
        }
      }
    }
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

export function ToolCallRow({
  row,
  onOpenChildSession,
  subagentRow,
}: {
  row: ToolRow;
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
  subagentRow?: ConversationRowOf<"subagent">;
}) {
  // Agent/Task 走单行分支：ZCode 产品边界是"父对话只有摘要，完整子会话在侧面板"。
  // 必须在 useState 之前分流，否则两条渲染路径共用展开状态会互相污染。
  if (isSubagentDispatchToolName(row.toolName)) {
    return (
      <SubagentToolCallRow
        row={row}
        onOpenChildSession={onOpenChildSession}
        subagentRow={subagentRow}
      />
    );
  }
  return <ExpandableToolCallRow row={row} />;
}

function ExpandableToolCallRow({ row }: { row: ToolRow }) {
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
          <>
            <ToolCallProgressIndicator />
            <ToolElapsedTime startedAt={row.startedAt} />
          </>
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
    // 活动项（ZCode `getActiveAssistantSummaryItem`）：流式思考或运行中工具。
    // 尾组「有活动项」时显示统计 + 扫光文字；只有间隙（无活动项）才翻滚预览。
    const hasActiveItem = rows.some((row) =>
      row.kind === "reasoning"
        ? row.state === "streaming"
        : isRunningStatus(row.status),
    );
    const showRollingPreview = groupRunning && !hasActiveItem && !open;
    const previewRow = rows.at(-1);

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
          {showRollingPreview && previewRow ? (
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

        <CollapsiblePanel open={open}>
          {/* 分组内容照 ZCode ConsecutiveSummaryGroup：左侧导线 + gap-2，
            子项不再重复图标与思考导线。展开上限 16lh + 30 spacing，
            超出后在组内滚动；否则 20 条工具会把整轮撑到无限高。
            贴底跟随与滚动遮罩照 ZCode useBottomFollowingScroll/scrollMask。 */}
          <div
            ref={scroll.scrollRef}
            onScroll={scroll.onScroll}
            style={scroll.maskStyle}
            data-scroll-mask={scroll.maskData}
            className="relative mt-2 ml-2 flex max-h-[calc(16lh+30*var(--spacing))] flex-col gap-2 overflow-y-auto pl-4 before:absolute before:inset-y-0 before:left-0 before:border-l before:border-[var(--color-border)] [&_[data-reasoning-content]]:ml-0 [&_[data-reasoning-content]]:border-l-0 [&_[data-reasoning-content]]:pl-0 [&_[data-tool-icon]]:hidden"
          >
            <div ref={scroll.contentRef} className="flex flex-col gap-2">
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
    // 回调由 Workbench 的 useCallback 稳定，引用变化即真实变化。
    prev.onOpenChildSession === next.onOpenChildSession,
);

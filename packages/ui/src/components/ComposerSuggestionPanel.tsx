import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CircleAlertIcon, Info } from "lucide-react";
import { cn } from "../lib/cn.js";
import {
  EMPTY_SCROLL_MASK_STATE,
  getVerticalScrollMaskStyle,
  resolveVerticalScrollMaskState,
  type ScrollMaskState,
} from "../lib/scrollMask.js";

/**
 * composer 建议面板（照 ZCode `mentions/components/MentionPanel` 移植）。
 *
 * 同一个面板承载三种来源：`+` 添加上下文菜单、`@` 文件引用、`/` 斜杠命令。
 *
 * 与 ZCode 的差异只有虚拟列表：ZCode 用 `@tanstack/react-virtual` 承载上千
 * 候选；Vela 没有引入该依赖，改为直接渲染（服务端已按 limit 截断，最多
 * 1000 条）。行高与内边距保持 ZCode 的 `34px` 视觉节奏——`h-8` 行 + `py-px`
 * 外层，选中项滚动定位用 `scrollIntoView({block:"nearest"})`。
 *
 * 视觉常量照 ZCode：
 * - 面板壳 `mb-1 rounded-2xl border bg-menu shadow-xs`（Vela 的 `--color-panel`
 *   就是菜单底色）；
 * - 选项行 `h-8 rounded-xl px-3`，图标 `size-4`，名称 `text-ui-base font-medium`，
 *   路径与元信息 `text-ui-xs text-foreground-subtlest`；
 * - 分区标题 `h-8 px-3 text-ui-base font-semibold uppercase tracking-wide`；
 * - 状态行：加载骨架 / 错误（红底）/ 提示（CircleAlertIcon）/ 空态。
 */

export interface ComposerSuggestionOption {
  id: string;
  label: string;
  description?: string;
  meta?: string;
  disabled?: boolean;
  /**
   * 行内容（ZCode `MentionPanelOption.content`）：给出后整行由它渲染，
   * label/description 只用于无障碍与选中逻辑。
   */
  content?: ReactNode;
  /** 禁选原因；无自定义 content 时展示在描述位。 */
  disabledReason?: string;
}

export interface ComposerSuggestionSection {
  id: string;
  title: string;
  options: ComposerSuggestionOption[];
  loading?: boolean;
  errorText?: string | null;
  /** 组内弱提示（不用错误行的红底）。 */
  noticeText?: string | null;
  emptyText?: string;
  /** 只有这一组可见时也显示标题（面板用于说明来源）。 */
  showHeader?: boolean;
}

interface PanelRowStatus {
  kind: "status";
  sectionId: string;
  content: "loading" | "error" | "notice" | "empty";
  text: string;
}

interface PanelRowHeader {
  kind: "section_header";
  sectionId: string;
  title: string;
}

interface PanelRowOption {
  kind: "option";
  sectionId: string;
  option: ComposerSuggestionOption;
  flatOptionIndex: number;
}

type PanelRow = PanelRowStatus | PanelRowHeader | PanelRowOption;

const LOADING_ROW_COUNT = 4;

export const SECTION_HEADER_CLASS_NAME =
  "flex h-8 items-center px-3 text-ui-base font-semibold uppercase tracking-wide text-[var(--color-foreground-subtle)]";

export function buildPanelRows(
  sections: readonly ComposerSuggestionSection[],
): PanelRow[] {
  const rows: PanelRow[] = [];
  let flatOptionIndex = 0;
  const shouldRenderSectionHeader = sections.length > 1;

  for (const section of sections) {
    if (
      (shouldRenderSectionHeader || section.showHeader) &&
      section.title.trim().length > 0
    ) {
      rows.push({
        kind: "section_header",
        sectionId: section.id,
        title: section.title,
      });
    }

    if (section.errorText) {
      rows.push({
        kind: "status",
        sectionId: section.id,
        content: "error",
        text: section.errorText,
      });
    } else if (section.noticeText) {
      rows.push({
        kind: "status",
        sectionId: section.id,
        content: "notice",
        text: section.noticeText,
      });
    } else if (section.loading) {
      rows.push({
        kind: "status",
        sectionId: section.id,
        content: "loading",
        text: "",
      });
    } else if (section.options.length === 0) {
      rows.push({
        kind: "status",
        sectionId: section.id,
        content: "empty",
        text: section.emptyText ?? "",
      });
    } else {
      for (const option of section.options) {
        rows.push({
          kind: "option",
          sectionId: section.id,
          option,
          flatOptionIndex,
        });
        flatOptionIndex += 1;
      }
    }
  }

  return rows;
}

export function ComposerSuggestionPanel({
  title,
  description,
  trigger,
  sections,
  selectedIndex,
  hasActiveQuery,
  emptyText,
  listMaxHeight,
  footer,
  onSelect,
}: {
  title: string;
  /** 空 query 时显示在 footer 下的一行说明（ZCode `description`）。 */
  description?: string;
  trigger: string;
  sections: readonly ComposerSuggestionSection[];
  selectedIndex: number;
  hasActiveQuery: boolean;
  emptyText?: string;
  /** 覆盖列表 `max-h-56`（`+` 菜单按可用高度动态计算，ZCode 同款）。 */
  listMaxHeight?: string;
  footer?: ReactNode;
  onSelect(index: number): void;
}) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [hoveredOptionIndex, setHoveredOptionIndex] = useState<number | null>(
    null,
  );
  const [scrollMaskState, setScrollMaskState] = useState<ScrollMaskState>(
    EMPTY_SCROLL_MASK_STATE,
  );

  const rows = useMemo(() => buildPanelRows(sections), [sections]);
  const scrollMaskStyle = useMemo(
    () => getVerticalScrollMaskStyle(scrollMaskState),
    [scrollMaskState],
  );

  const updateScrollMaskState = (): void => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) {
      setScrollMaskState(EMPTY_SCROLL_MASK_STATE);
      return;
    }
    const nextState = resolveVerticalScrollMaskState({
      clientHeight: scrollContainer.clientHeight,
      scrollHeight: scrollContainer.scrollHeight,
      scrollTop: scrollContainer.scrollTop,
    });
    setScrollMaskState((current) =>
      current.showTop === nextState.showTop &&
      current.showBottom === nextState.showBottom
        ? current
        : nextState,
    );
  };

  // 选中项身份 = 查询 + 选中序号 + 该行的 key（ZCode `selectionIdentity`）：
  // 同一结果的刷新（后台事件导致 options 换引用）不重新定位，否则用户滚到
  // 中段的列表会被拉回开头（ZCode ZCT-2122356778527907840 的根因）。
  const selectedRow = rows.find(
    (row): row is PanelRowOption =>
      row.kind === "option" && row.flatOptionIndex === selectedIndex,
  );
  const selectedKey = selectedRow ? selectedRow.option.id : null;
  const revealedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;
    updateScrollMaskState();

    if (!selectedKey) return;
    const identity = `${selectedIndex}:${selectedKey}`;
    if (revealedKeyRef.current === identity) return;
    revealedKeyRef.current = identity;

    const selected = scrollContainer.querySelector<HTMLElement>(
      '[data-selected="true"]',
    );
    selected?.scrollIntoView({ block: "nearest" });
    // rows.length 参与依赖：加载占位换成结果行后高度变化，需要重算遮罩。
  }, [rows.length, selectedIndex, selectedKey]);

  return (
    <div
      className="mb-1 overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] shadow-xs"
      data-trigger={trigger}
    >
      {rows.length > 0 ? (
        <div
          ref={scrollContainerRef}
          className="max-h-56 overflow-y-auto px-1 py-[3px] [overflow-anchor:none]"
          role="listbox"
          aria-label={title}
          onScroll={updateScrollMaskState}
          onMouseLeave={() => setHoveredOptionIndex(null)}
          style={{
            ...scrollMaskStyle,
            ...(listMaxHeight ? { maxHeight: listMaxHeight } : {}),
          }}
        >
          {rows.map((row) => {
            if (row.kind === "status") {
              return <StatusRow key={`status-${row.sectionId}`} row={row} />;
            }
            if (row.kind === "section_header") {
              return (
                <div
                  key={`header-${row.sectionId}`}
                  className={SECTION_HEADER_CLASS_NAME}
                  data-section-id={row.sectionId}
                >
                  {row.title}
                </div>
              );
            }
            return (
              <OptionRow
                key={row.option.id}
                row={row}
                isSelected={row.flatOptionIndex === selectedIndex}
                isHovered={row.flatOptionIndex === hoveredOptionIndex}
                onSelect={onSelect}
                onHover={setHoveredOptionIndex}
              />
            );
          })}
        </div>
      ) : hasActiveQuery && emptyText ? (
        <div className="flex items-center justify-between px-4 py-3 text-ui-base text-[var(--color-foreground-subtlest)]">
          {emptyText}
        </div>
      ) : null}
      {!hasActiveQuery && footer ? footer : null}
      {!hasActiveQuery && description ? (
        <div className="flex items-center gap-2 px-4 py-3 text-ui-base text-[var(--color-foreground-subtle)]">
          <Info className="size-4 shrink-0 text-[var(--color-foreground)]" />
          <span>{description}</span>
        </div>
      ) : null}
    </div>
  );
}

function StatusRow({ row }: { row: PanelRowStatus }) {
  if (row.content === "loading") {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={row.text}
        data-section-id={row.sectionId}
      >
        {Array.from({ length: LOADING_ROW_COUNT }, (_, index) => (
          <div key={index} aria-hidden="true" className="py-px">
            <div className="flex h-8 items-center gap-3 px-3 motion-safe:animate-pulse">
              <span className="size-5 shrink-0 rounded-md bg-[var(--color-surface-hover)]" />
              <span className="h-3 w-28 rounded-sm bg-[var(--color-surface-hover)]" />
              <span className="hidden h-2.5 w-40 rounded-sm bg-[var(--color-surface-hover)] sm:block" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (row.content === "error") {
    return (
      <div
        className="rounded-xl bg-[var(--color-danger-surface)] px-5 py-2 text-ui-base text-[var(--color-danger)]"
        data-section-id={row.sectionId}
      >
        {row.text}
      </div>
    );
  }

  if (row.content === "notice") {
    return (
      <div
        className="flex items-center gap-2 rounded-xl px-5 py-2 text-ui-sm text-[var(--color-foreground-subtle)]"
        data-section-id={row.sectionId}
      >
        <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{row.text}</span>
      </div>
    );
  }

  return (
    <div
      className="rounded-xl px-5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]"
      data-section-id={row.sectionId}
    >
      {row.text}
    </div>
  );
}

function OptionRow({
  row,
  isSelected,
  isHovered,
  onSelect,
  onHover,
}: {
  row: PanelRowOption;
  isSelected: boolean;
  isHovered: boolean;
  onSelect(index: number): void;
  onHover(index: number | null): void;
}) {
  const { option, flatOptionIndex } = row;
  const isDisabled = option.disabled === true;

  return (
    <div className="w-full py-px">
      <button
        type="button"
        role="option"
        aria-selected={isSelected}
        aria-disabled={isDisabled}
        disabled={isDisabled}
        data-section-id={row.sectionId}
        data-option-id={option.id}
        data-option-index={flatOptionIndex}
        data-selected={isSelected ? "true" : "false"}
        data-disabled={isDisabled ? "true" : "false"}
        className={cn(
          "flex h-8 w-full items-center gap-3 rounded-xl px-3 text-left transition-colors",
          isDisabled
            ? "cursor-not-allowed opacity-50"
            : isSelected
              ? "bg-[var(--color-selected)]"
              : isHovered
                ? "bg-[var(--color-hover)]"
                : "hover:bg-[var(--color-hover)]",
        )}
        onMouseDown={(event) => {
          // mousedown 抢焦点会让 textarea 失焦、光标位置丢失；ZCode 同款处理。
          event.preventDefault();
          // 禁选项不触发选择：fail closed。
          if (isDisabled) return;
          onSelect(flatOptionIndex);
        }}
        onMouseEnter={() => onHover(isDisabled ? null : flatOptionIndex)}
      >
        {option.content ? (
          <>{option.content}</>
        ) : (
          <span className="flex min-w-0 flex-1">
            <span className="flex flex-auto items-center gap-2">
              <span className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
                {option.label}
              </span>
              {option.meta ? (
                <span className="shrink-0 text-ui-xs text-[var(--color-foreground-subtlest)]">
                  {option.meta}
                </span>
              ) : null}
            </span>
            <span className="mt-1 block truncate text-ui-xs text-[var(--color-foreground-subtlest)]">
              {isDisabled && option.disabledReason
                ? option.disabledReason
                : option.description}
            </span>
          </span>
        )}
      </button>
    </div>
  );
}

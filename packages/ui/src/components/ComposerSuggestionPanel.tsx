import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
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
 * 同一个面板承载三种来源：`+` 添加上下文菜单、`@` 文件引用、`/` 斜杠命令；
 * 分区结构与视觉照 ZCode —— 分区标题、选项行（图标 + 名称 + 描述）、
 * 键盘选中底色、上下滚动渐隐遮罩、无查询时展示的快捷键 footer。
 *
 * 与 ZCode 的差异：ZCode 用虚拟列表承载上千候选；Vela 候选在搜索层已截断
 * 到 100 条以内，这里直接渲染即可（虚拟列表依赖未引入）。
 */

export interface ComposerSuggestionOption {
  id: string;
  label: string;
  description?: string;
  meta?: string;
  disabled?: boolean;
  /** 行首图标（ZCode `option.content` 的位置）。 */
  icon?: ReactNode;
}

export interface ComposerSuggestionSection {
  id: string;
  title: string;
  options: ComposerSuggestionOption[];
  loading?: boolean;
  errorText?: string | null;
  emptyText?: string;
  /** 只有这一组可见时也显示标题（面板用于说明来源）。 */
  showHeader?: boolean;
}

interface PanelRowStatus {
  kind: "status";
  sectionId: string;
  content: "loading" | "error" | "empty";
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

const LOADING_ROW_COUNT = 3;

function buildPanelRows(sections: readonly ComposerSuggestionSection[]): PanelRow[] {
  const visibleSections = sections.filter(
    (section) =>
      section.loading ||
      Boolean(section.errorText) ||
      section.options.length > 0 ||
      Boolean(section.emptyText?.trim()),
  );
  const showHeaders =
    sections.filter((section) => section.options.length > 0 || section.loading).length > 1;

  const rows: PanelRow[] = [];
  let flatOptionIndex = 0;
  for (const section of visibleSections) {
    const shouldRenderHeader =
      (showHeaders || section.showHeader) && section.title.trim().length > 0;
    if (shouldRenderHeader) {
      rows.push({ kind: "section_header", sectionId: section.id, title: section.title });
    }
    if (section.loading) {
      rows.push({ kind: "status", sectionId: section.id, content: "loading", text: "" });
      continue;
    }
    if (section.errorText) {
      rows.push({ kind: "status", sectionId: section.id, content: "error", text: section.errorText });
      continue;
    }
    if (section.options.length === 0 && section.emptyText?.trim()) {
      rows.push({ kind: "status", sectionId: section.id, content: "empty", text: section.emptyText });
      continue;
    }
    for (const option of section.options) {
      rows.push({ kind: "option", sectionId: section.id, option, flatOptionIndex });
      flatOptionIndex += 1;
    }
  }
  return rows;
}

export function ComposerSuggestionPanel({
  title,
  trigger,
  sections,
  selectedIndex,
  hasActiveQuery,
  emptyText,
  footer,
  onSelect,
  onHover,
}: {
  title: string;
  trigger: string;
  sections: readonly ComposerSuggestionSection[];
  selectedIndex: number;
  hasActiveQuery: boolean;
  emptyText?: string;
  footer?: ReactNode;
  onSelect(index: number): void;
  onHover?(index: number | null): void;
}) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollMaskState, setScrollMaskState] = useState<ScrollMaskState>(EMPTY_SCROLL_MASK_STATE);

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
      current.showTop === nextState.showTop && current.showBottom === nextState.showBottom
        ? current
        : nextState,
    );
  };

  // 行数或选中项变化都可能改变滚动范围；选中项必须始终可见（键盘导航）。
  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;
    updateScrollMaskState();

    const selected = scrollContainer.querySelector<HTMLElement>('[data-selected="true"]');
    selected?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, rows.length]);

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
          onMouseLeave={() => onHover?.(null)}
          style={scrollMaskStyle}
        >
          {rows.map((row) => {
            if (row.kind === "status") {
              if (row.content === "loading") {
                return (
                  <div key={`status-${row.sectionId}`} role="status" aria-busy="true">
                    {Array.from({ length: LOADING_ROW_COUNT }, (_, loadingIndex) => (
                      <div key={loadingIndex} aria-hidden="true" className="py-px">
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
                    key={`status-${row.sectionId}`}
                    className="rounded-xl bg-[var(--color-danger-surface)] px-5 py-2 text-ui-base text-[var(--color-danger)]"
                  >
                    {row.text}
                  </div>
                );
              }
              return (
                <div
                  key={`status-${row.sectionId}`}
                  className="rounded-xl px-5 py-2 text-ui-base text-[var(--color-foreground-subtlest)]"
                >
                  {row.text}
                </div>
              );
            }

            if (row.kind === "section_header") {
              return (
                <div
                  key={`header-${row.sectionId}`}
                  className="flex h-8 items-center px-3 text-ui-base font-semibold uppercase tracking-wide text-[var(--color-foreground-subtle)]"
                >
                  {row.title}
                </div>
              );
            }

            const isSelected = row.flatOptionIndex === selectedIndex;
            const isDisabled = row.option.disabled === true;
            return (
              <div key={row.option.id} className="w-full py-px">
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={isDisabled}
                  disabled={isDisabled}
                  data-selected={isSelected ? "true" : "false"}
                  data-option-index={row.flatOptionIndex}
                  className={cn(
                    "flex h-8 w-full items-center gap-3 rounded-xl px-3 text-left transition-colors",
                    isDisabled
                      ? "cursor-not-allowed opacity-50"
                      : isSelected
                        ? "bg-[var(--color-selected)]"
                        : "hover:bg-[var(--color-hover)]",
                  )}
                  onMouseDown={(event) => {
                    // mousedown 抢焦点会让 textarea 失焦、光标位置丢失；ZCode 同款处理。
                    event.preventDefault();
                    if (isDisabled) return;
                    onSelect(row.flatOptionIndex);
                  }}
                  onMouseEnter={() => onHover?.(isDisabled ? null : row.flatOptionIndex)}
                >
                  {row.option.icon ? (
                    <span className="flex size-4 shrink-0 items-center justify-center text-[var(--color-foreground-subtle)]">
                      {row.option.icon}
                    </span>
                  ) : null}
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0 shrink-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
                      {row.option.label}
                    </span>
                    {row.option.description ? (
                      <span className="min-w-0 flex-1 truncate text-ui-xs text-[var(--color-foreground-subtlest)]">
                        {row.option.description}
                      </span>
                    ) : null}
                    {row.option.meta ? (
                      <span className="shrink-0 text-ui-xs text-[var(--color-foreground-subtlest)]">
                        {row.option.meta}
                      </span>
                    ) : null}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      ) : hasActiveQuery && emptyText ? (
        <div className="flex items-center justify-between px-4 py-3 text-ui-base text-[var(--color-foreground-subtlest)]">
          {emptyText}
        </div>
      ) : null}
      {!hasActiveQuery ? footer : null}
    </div>
  );
}

import { useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CircleAlert, Search } from "lucide-react";
import { t } from "../i18n/messages.js";
import { cn } from "../lib/cn.js";
import { ScrollFadeViewport } from "./ui/scroll-fade-viewport.js";

export interface ComposerSuggestionOption {
  id: string;
  label: string;
  description?: string;
  meta?: string;
  disabled?: boolean;
  content?: ReactNode;
  disabledReason?: string;
}

export interface ComposerSuggestionSection {
  id: string;
  title: string;
  options: ComposerSuggestionOption[];
  loading?: boolean;
  errorText?: string | null;
  noticeText?: string | null;
  emptyText?: string;
  showHeader?: boolean;
}

interface PanelRowStatus {
  kind: "status";
  sectionId: string;
  content: "loading" | "error" | "notice" | "empty";
  text: string;
}

interface PanelRowOption {
  kind: "option";
  sectionId: string;
  option: ComposerSuggestionOption;
  flatOptionIndex: number;
}

type PanelRow = PanelRowStatus | PanelRowOption | {
  kind: "section_header";
  sectionId: string;
  title: string;
};

export const SECTION_HEADER_CLASS_NAME =
  "flex h-8 items-center px-3 text-ui-base font-semibold uppercase tracking-wide text-foreground-subtle";

// 只合并无结果提示。加载、失败与禁用原因仍归各自的来源，不能被其它组的结果遮住。
export function buildPanelRows(
  sections: readonly ComposerSuggestionSection[],
  collapseEmpty = false,
): PanelRow[] {
  const rows: PanelRow[] = [];
  let flatOptionIndex = 0;
  const visible = collapseEmpty
    ? sections.filter((s) => s.options.length || s.errorText || s.noticeText || s.loading)
    : sections;
  for (const section of visible) {
    const sectionId = section.id;
    if ((visible.length > 1 || section.showHeader) && section.title.trim()) {
      rows.push({ kind: "section_header", sectionId, title: section.title });
    }
    if (section.errorText || section.noticeText) {
      rows.push({
        kind: "status", sectionId,
        content: section.errorText ? "error" : "notice",
        text: section.errorText || section.noticeText || "",
      });
    } else if (section.loading) {
      rows.push({ kind: "status", sectionId, content: "loading", text: t("chat.mention.category.loading") });
    } else if (section.options.length === 0) {
      rows.push({ kind: "status", sectionId, content: "empty", text: section.emptyText ?? "" });
    } else {
      for (const option of section.options) {
        rows.push({ kind: "option", sectionId, option, flatOptionIndex: flatOptionIndex++ });
      }
    }
  }
  return rows;
}

export function ComposerSuggestionPanel({
  title, trigger, sections, selectedIndex, selectionScope,
  hasActiveQuery, emptyText, listMaxHeight, footer, onSelect,
}: {
  title: string;
  trigger: "+" | "@" | "/";
  sections: readonly ComposerSuggestionSection[];
  selectedIndex: number;
  selectionScope?: string | null;
  hasActiveQuery: boolean;
  emptyText?: string;
  listMaxHeight?: string;
  footer?: ReactNode;
  onSelect(index: number): void;
}) {
  const actionMenu = trigger === "+";
  const viewport = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => buildPanelRows(sections, !actionMenu), [sections, actionMenu]);
  const getItemKey = useCallback((index: number) => {
    const row = rows[index];
    if (!row) return index;
    return JSON.stringify([row.sectionId, row.kind, row.kind === "option" ? row.option.id : row.kind === "status" ? row.content : ""]);
  }, [rows]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getItemKey,
    getScrollElement: () => viewport.current,
    estimateSize: (index) => {
      const row = rows[index];
      return row?.kind === "status" ? row.content === "loading" ? 136 : 40 : 34;
    },
    overscan: 8,
  });
  const selectedVirtualIndex = useMemo(() => rows.findIndex((row) =>
    row.kind === "option" && row.flatOptionIndex === selectedIndex), [rows, selectedIndex]);
  const revealed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (selectedVirtualIndex < 0 || !viewport.current) {
      revealed.current = null;
      return;
    }
    const identity = JSON.stringify([selectionScope, selectedIndex, getItemKey(selectedVirtualIndex)]);
    if (identity === revealed.current) return;
    revealed.current = identity;
    const heading = selectedIndex === 0 && rows[selectedVirtualIndex - 1]?.kind === "section_header";
    virtualizer.scrollToIndex(heading ? selectedVirtualIndex - 1 : selectedVirtualIndex, { align: heading ? "start" : "auto" });
  }, [rows, getItemKey, selectedIndex, selectedVirtualIndex, selectionScope, virtualizer]);

  return (
    <div
      data-trigger={trigger}
      className="mb-1 overflow-hidden rounded-2xl border border-border bg-menu shadow-xs"
    >
      {rows.length ? (
        <ScrollFadeViewport
          ref={viewport}
          className="max-h-56 flex-none overflow-x-hidden overscroll-contain px-1 py-0.75 [overflow-anchor:none]"
          role="listbox"
          aria-label={title}
          style={{ maxHeight: listMaxHeight }}
        >
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              return (
                <div key={item.key} data-index={item.index} className="absolute top-0 left-0 w-full"
                  ref={row.kind === "status" ? virtualizer.measureElement : undefined}
                  style={{ transform: `translateY(${item.start}px)` }}>
                  {row.kind === "status" ? <StatusRow row={row} /> : row.kind === "section_header" ? (
                    <div className={SECTION_HEADER_CLASS_NAME} data-section-id={row.sectionId} data-section-heading="">
                      {row.title}
                    </div>
                  ) : (
                    <OptionRow row={row} selected={row.flatOptionIndex === selectedIndex} onSelect={onSelect} />
                  )}
                </div>
              );
            })}
          </div>
        </ScrollFadeViewport>
      ) : (
        <div role="status" className="flex items-center gap-2 px-4 py-3 text-ui-base text-foreground-subtle">
          <Search className="size-4 shrink-0" aria-hidden />
          {hasActiveQuery ? emptyText : sections[0]?.emptyText ?? emptyText}
        </div>
      )}
      {!hasActiveQuery && footer}
    </div>
  );
}

function StatusRow({ row }: { row: PanelRowStatus }) {
  if (row.content === "loading") {
    return (
      <div role="status" aria-busy="true" aria-label={row.text} data-section-id={row.sectionId}>
        {[0, 1, 2, 3].map((index) => (
          <div key={index} aria-hidden className="flex h-8 items-center gap-2.5 px-2.5 motion-safe:animate-pulse">
            <span className="size-4 shrink-0 rounded-sm bg-surface-hover" />
            <span className="h-3 w-28 rounded-sm bg-surface-hover" />
            <span className="h-2.5 w-40 rounded-sm bg-surface-hover" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div
      role="status" data-section-id={row.sectionId}
      className={cn("flex items-start gap-2 rounded-md px-3 py-2 text-ui-caption text-foreground-subtle", row.content === "error" && "bg-danger-surface text-danger")}
    >
      {row.content !== "empty" && <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
      <span className="min-w-0 wrap-anywhere">{row.text}</span>
    </div>
  );
}

function OptionRow({ row, selected, onSelect }: {
  row: PanelRowOption;
  selected: boolean;
  onSelect(index: number): void;
}) {
  const { option, flatOptionIndex } = row;
  const disabled = option.disabled === true;
  return (
    <div className="w-full py-px">
      <button
        type="button" role="option" tabIndex={-1}
        aria-selected={selected} aria-disabled={disabled} disabled={disabled}
        data-section-id={row.sectionId} data-option-id={option.id}
        data-option-index={flatOptionIndex} data-selected={selected} data-disabled={disabled}
        className={cn(
          "flex h-8 w-full items-center gap-3 rounded-xl px-3 text-left transition-colors duration-100 motion-reduce:transition-none",
          disabled ? "cursor-not-allowed opacity-60" : selected ? "bg-selected" : "hover:bg-hover",
        )}
        onMouseDown={(event) => {
          event.preventDefault();
          if (!disabled && event.button === 0) onSelect(flatOptionIndex);
        }}
      >
        {option.content ?? (
          <>
            <span className="truncate text-ui-base font-medium">{option.label}</span>
            <span className="truncate text-ui-caption text-foreground-subtle">{option.disabledReason ?? option.description}</span>
          </>
        )}
      </button>
    </div>
  );
}

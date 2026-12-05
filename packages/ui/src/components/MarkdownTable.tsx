import { useDismissOnApprovalNavigation } from "../store/StoreProvider.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Copy, Download, Maximize2, X } from "lucide-react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { Button } from "./ui/button.js";

/**
 * 消息里的 Markdown 表格（照 ZCode `components/ai-elements/markdown-table.tsx`）。
 *
 * 结构：工具栏在圆角边框之外（copy / download / fullscreen）→ 圆角边框 →
 * 横向滚动 viewport → `border-separate` 表格；表头与单元格用 ZCode 的
 * `px-3 py-2 border-b` 样式，行 hover 跟随主题。ZCode 用 1455 行实现吸底
 * 虚拟滚动条与跨列宽借用；Vela 的滚动容器不同，这里用 `sticky bottom-2`
 * 的横向滚动条表达同一交互，避免把 ZCode 的 transform 几何常量搬进来后
 * 与 Vela 时间线脱节。
 */

type NodeProp = { node?: unknown };

export type MarkdownTableRows = string[][];

const SCROLLBAR_HIDE_CLASS_NAME = "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

function normalizeTableCellText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function escapeMarkdownTableCell(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

function escapeCsvCell(value: string): string {
  // 表格内容来自模型输出，属于不可信输入：CSV 被表格软件打开时会解释
  // 公式前缀，下载前统一把公式型单元格降级成纯文本。
  const safeValue = /^[\t\r\n]/u.test(value) || /^[\s]*[=+\-@]/u.test(value) ? `'${value}` : value;
  if (!/[",\r\n]/u.test(safeValue)) return safeValue;
  return `"${safeValue.replace(/"/g, '""')}"`;
}

function buildMarkdownTableText(rows: MarkdownTableRows): string {
  if (rows.length === 0) return "";
  const columnCount = Math.max(...rows.map((row) => row.length), 1);
  const normalizedRows = rows.map((row) =>
    Array.from({ length: columnCount }, (_, index) => escapeMarkdownTableCell(row[index] ?? "")),
  );
  const header = normalizedRows[0] ?? [];
  const separator = Array.from({ length: columnCount }, () => "---");
  return [header, separator, ...normalizedRows.slice(1)]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
}

function buildCsvTableText(rows: MarkdownTableRows): string {
  const csv = rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
  // 无 BOM 的 UTF-8 CSV 会被 Excel 按本地代码页解析，中文变乱码。
  return `\uFEFF${csv}`;
}

function readRowsFromTable(table: HTMLTableElement | null): MarkdownTableRows {
  if (!table) return [];
  return Array.from(table.querySelectorAll("tr"))
    .map((row) =>
      Array.from(row.querySelectorAll("th,td")).map((cell) =>
        normalizeTableCellText(cell.textContent ?? ""),
      ),
    )
    .filter((row) => row.length > 0);
}

interface ScrollMetrics {
  hasOverflow: boolean;
  atStart: boolean;
  atEnd: boolean;
  trackWidth: number;
  thumbLeft: number;
  thumbWidth: number;
}

const EMPTY_SCROLL_METRICS: ScrollMetrics = {
  hasOverflow: false,
  atStart: true,
  atEnd: true,
  trackWidth: 0,
  thumbLeft: 0,
  thumbWidth: 0,
};

function resolveScrollMetrics(
  viewport: HTMLElement | null,
  track: HTMLElement | null,
): ScrollMetrics {
  if (!viewport || !track) return EMPTY_SCROLL_METRICS;
  const trackWidth = track.clientWidth;
  const scrollMax = viewport.scrollWidth - viewport.clientWidth;
  const hasOverflow = scrollMax > 1 && trackWidth > 0;
  if (!hasOverflow) return { ...EMPTY_SCROLL_METRICS, trackWidth };

  const thumbWidth = Math.min(
    trackWidth,
    Math.max(16, trackWidth * (viewport.clientWidth / viewport.scrollWidth)),
  );
  const maxThumbLeft = Math.max(0, trackWidth - thumbWidth);
  const thumbLeft =
    scrollMax <= 0 ? 0 : Math.min(maxThumbLeft, (viewport.scrollLeft / scrollMax) * maxThumbLeft);

  return {
    hasOverflow,
    atStart: viewport.scrollLeft <= 1,
    atEnd: viewport.scrollLeft >= scrollMax - 1,
    trackWidth,
    thumbLeft,
    thumbWidth,
  };
}

/** 工具栏按钮：ZCode `MarkdownTableActionButton` 的 ghost icon 形态。 */
function TableActionButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      className="size-6 text-[var(--color-foreground-subtle)]"
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

export function MarkdownTable({ className, children, node: _node, ...props }: ComponentProps<"table"> & NodeProp) {
  const tableRef = useRef<HTMLTableElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbDragOffsetRef = useRef<number | null>(null);
  const [metrics, setMetrics] = useState<ScrollMetrics>(EMPTY_SCROLL_METRICS);
  const [previewOpen, setPreviewOpen] = useState(false);
  useDismissOnApprovalNavigation(previewOpen, () => setPreviewOpen(false));
  const [copied, setCopied] = useState(false);

  const measure = useCallback(() => {
    setMetrics(resolveScrollMetrics(viewportRef.current, trackRef.current));
  }, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure());
    observer?.observe(viewport);
    // 表格内容宽度（列数/单元格文本）变化不一定改变 viewport 尺寸；
    // 同时观察 table 才能刷新滚动条 thumb 比例。
    if (tableRef.current) observer?.observe(tableRef.current);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const getRows = useCallback(() => readRowsFromTable(tableRef.current), []);

  const handleCopyMarkdown = useCallback(() => {
    void navigator.clipboard
      .writeText(buildMarkdownTableText(getRows()))
      .then(() => setCopied(true))
      .catch(() => undefined);
  }, [getRows]);

  const handleDownloadCsv = useCallback(() => {
    const blob = new Blob([buildCsvTableText(getRows())], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "table.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [getRows]);

  const commitScrollFromClientX = useCallback(
    (clientX: number) => {
      const viewport = viewportRef.current;
      const track = trackRef.current;
      if (!viewport || !track) return;
      const trackRect = track.getBoundingClientRect();
      const trackWidth = trackRect.width;
      const scrollMax = viewport.scrollWidth - viewport.clientWidth;
      const thumbWidth = Math.min(
        trackWidth,
        Math.max(16, trackWidth * (viewport.clientWidth / Math.max(1, viewport.scrollWidth))),
      );
      const maxThumbLeft = Math.max(0, trackWidth - thumbWidth);
      if (maxThumbLeft <= 0 || scrollMax <= 0) return;
      const rawThumbLeft =
        thumbDragOffsetRef.current === null
          ? clientX - trackRect.left - thumbWidth / 2
          : clientX - trackRect.left - thumbDragOffsetRef.current;
      const nextThumbLeft = Math.min(maxThumbLeft, Math.max(0, rawThumbLeft));
      viewport.scrollLeft = (nextThumbLeft / maxThumbLeft) * scrollMax;
      measure();
    },
    [measure],
  );

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    thumbDragOffsetRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const preview = previewOpen ? (
    <TablePreview
      title={t("chat.table.previewTitle")}
      description={t("chat.table.previewDescription")}
      className={className}
      tableProps={props}
      onClose={() => setPreviewOpen(false)}
    >
      {children}
    </TablePreview>
  ) : null;

  return (
    <div className="my-0 flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-end gap-1">
        <TableActionButton
          label={copied ? t("chat.table.copied") : t("chat.table.copy")}
          onClick={handleCopyMarkdown}
        >
          <Copy className="size-3.5" />
        </TableActionButton>
        <TableActionButton label={t("chat.table.download")} onClick={handleDownloadCsv}>
          <Download className="size-3.5" />
        </TableActionButton>
        <TableActionButton
          label={t("chat.table.preview")}
          onClick={() => setPreviewOpen(true)}
        >
          <Maximize2 className="size-3.5" />
        </TableActionButton>
      </div>
      <div className="group/markdown-table-frame relative w-full">
        <div className="relative w-full overflow-hidden rounded-xl border border-[var(--color-border)]">
          <div
            ref={viewportRef}
            className={cn("w-full overflow-x-auto", SCROLLBAR_HIDE_CLASS_NAME)}
            onScroll={measure}
          >
            <table
              ref={tableRef}
              className={cn(
                "w-max min-w-full border-separate border-spacing-0 text-ui-base",
                className,
              )}
              {...props}
              data-streamdown="table"
            >
              {children}
            </table>
          </div>
          {!metrics.atStart ? (
            <div className="pointer-events-none absolute inset-y-0 left-0 w-6 shadow-[inset_12px_0_12px_-12px_color-mix(in_srgb,black_15%,transparent)]" />
          ) : null}
          {!metrics.atEnd ? (
            <div className="pointer-events-none absolute inset-y-0 right-0 w-6 shadow-[inset_-12px_0_12px_-12px_color-mix(in_srgb,black_15%,transparent)]" />
          ) : null}
        </div>
        {metrics.hasOverflow ? (
          <div
            ref={trackRef}
            aria-hidden="true"
            className="sticky bottom-2 z-10 mt-1 h-3.5 w-full touch-none rounded-full bg-[color-mix(in_srgb,var(--color-foreground)_8%,transparent)]"
            onPointerCancel={endDrag}
            onPointerDown={(event) => {
              thumbDragOffsetRef.current = null;
              event.currentTarget.setPointerCapture(event.pointerId);
              commitScrollFromClientX(event.clientX);
            }}
            onPointerMove={(event) => {
              // thumb 的 pointerdown 会 stopPropagation 并自己捕获指针；
              // 这里只处理"按在轨道上拖动"的跳转/拖拽。
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
              commitScrollFromClientX(event.clientX);
            }}
            onPointerUp={endDrag}
          >
            <div
              className="h-3 rounded-full bg-[color-mix(in_srgb,var(--color-foreground)_20%,transparent)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-foreground)_40%,transparent)]"
              style={{
                width: `${String(metrics.thumbWidth)}px`,
                transform: `translateX(${String(metrics.thumbLeft)}px)`,
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                const track = trackRef.current;
                if (!track) return;
                const trackRect = track.getBoundingClientRect();
                thumbDragOffsetRef.current = Math.max(
                  0,
                  event.clientX - trackRect.left - metrics.thumbLeft,
                );
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                event.stopPropagation();
                if (thumbDragOffsetRef.current === null) return;
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                commitScrollFromClientX(event.clientX);
              }}
              onPointerUp={endDrag}
            />
          </div>
        ) : null}
      </div>
      {preview}
    </div>
  );
}

/** 全屏预览：Vela 没有 Radix Dialog，用 portal + ESC/遮罩关闭表达同一交互。 */
function TablePreview({
  title,
  description,
  className,
  tableProps,
  onClose,
  children,
}: {
  title: string;
  description: string;
  className?: string;
  tableProps: ComponentProps<"table">;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[calc(100vh-2rem)] w-max max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] p-4 shadow-[var(--shadow-panel)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-ui-base font-semibold text-[var(--color-foreground)]">{title}</div>
            <div className="mt-0.5 text-ui-caption text-[var(--color-foreground-subtle)]">
              {description}
            </div>
          </div>
          <Button variant="ghost" size="icon" aria-label={t("chat.table.close")} title={t("chat.table.close")} onClick={onClose}>
            <X className="size-4" />
          </Button>
        </div>
        <div className="min-h-0 overflow-auto rounded-xl border border-[var(--color-border)]">
          <table
            className={cn(
              "w-max min-w-full border-separate border-spacing-0 text-ui-base [&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-[var(--color-panel)]",
              className,
            )}
            {...tableProps}
            data-streamdown="table-preview"
          >
            {children}
          </table>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function MarkdownTableHeader({ className, node: _node, ...props }: ComponentProps<"thead"> & NodeProp) {
  return <thead className={cn("", className)} {...props} />;
}

export function MarkdownTableBody({ className, node: _node, ...props }: ComponentProps<"tbody"> & NodeProp) {
  return <tbody className={cn("", className)} {...props} />;
}

export function MarkdownTableRow({ className, node: _node, ...props }: ComponentProps<"tr"> & NodeProp) {
  return (
    <tr
      className={cn(
        "transition-colors last:[&>td]:border-b-0 hover:bg-[var(--color-hover)]",
        className,
      )}
      {...props}
    />
  );
}

export function MarkdownTableHead({ className, node: _node, ...props }: ComponentProps<"th"> & NodeProp) {
  return (
    <th
      className={cn(
        "min-w-16 max-w-md whitespace-normal break-words border-b border-[var(--color-border)] px-3 py-2 text-left font-normal text-[var(--color-foreground-subtlest)]",
        className,
      )}
      {...props}
    />
  );
}

export function MarkdownTableCell({ className, node: _node, ...props }: ComponentProps<"td"> & NodeProp) {
  return (
    <td
      className={cn(
        "min-w-16 max-w-md whitespace-normal break-words border-b border-[var(--color-border)] px-3 py-2 align-top text-[var(--color-foreground)]",
        className,
      )}
      {...props}
    />
  );
}

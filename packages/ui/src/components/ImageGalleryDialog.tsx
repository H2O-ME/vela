import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { t } from "../i18n/messages.js";

/**
 * 已发送图片画廊（照 ZCode `ImagePreviewDialog` 的导航子集）。
 *
 * 与 ZCode 的差异（据实裁剪）：
 * - 无视频/pdf 分支（Vela 附件只有 image/text，视频不在一期范围）；
 * - 无圈画编辑与下载（无对应服务面）；
 * - 保留：初始索引、左右切换（含键盘在输入控件外生效）、循环、错误态。
 */

export interface ImageGalleryItem {
  name: string;
  url: string;
}

export function ImageGalleryDialog({
  items,
  initialIndex,
  open,
  onOpenChange,
}: {
  items: readonly ImageGalleryItem[];
  initialIndex: number;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [imageError, setImageError] = useState(false);
  const activeRef = useRef(activeIndex);
  activeRef.current = activeIndex;

  useEffect(() => {
    if (!open) return;
    setActiveIndex(
      Math.min(Math.max(initialIndex, 0), Math.max(items.length - 1, 0)),
    );
    setImageError(false);
  }, [initialIndex, items.length, open]);

  const navigate = useCallback(
    (direction: -1 | 1) => {
      if (items.length <= 1) return;
      setImageError(false);
      setActiveIndex((current) => {
        const next = (current + direction + items.length) % items.length;
        return next;
      });
    },
    [items.length],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        event.target instanceof Element &&
        event.target.closest("input,textarea,[contenteditable=true]")
      ) {
        return;
      }
      if (event.key === "ArrowLeft") navigate(-1);
      else if (event.key === "ArrowRight") navigate(1);
      else if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate, onOpenChange, open]);

  if (!open) return null;
  const activeItem = items[activeIndex] ?? items[0];
  if (!activeItem) return null;
  const hasMultiple = items.length > 1;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={activeItem.name}
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--color-overlay)] p-6 animate-in fade-in-0 duration-100"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false);
      }}
    >
      <button
        type="button"
        aria-label={t("common.close")}
        title={t("common.close")}
        onClick={() => onOpenChange(false)}
        className="absolute right-4 top-4 z-20 flex size-9 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-panel)] text-[var(--color-foreground)] shadow-[var(--shadow-menu)] transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        <X className="size-4" strokeWidth={2} />
      </button>
      {hasMultiple ? (
        <>
          <button
            type="button"
            aria-label={t("markdownImage.previous")}
            title={t("markdownImage.previous")}
            onClick={() => navigate(-1)}
            className="absolute bottom-4 left-4 z-20 flex size-9 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-panel)] text-[var(--color-foreground)] shadow-[var(--shadow-menu)] transition-colors hover:bg-[var(--color-surface-hover)]"
          >
            <ArrowLeft className="size-4" strokeWidth={2} />
          </button>
          <button
            type="button"
            aria-label={t("markdownImage.next")}
            title={t("markdownImage.next")}
            onClick={() => navigate(1)}
            className="absolute bottom-4 right-4 z-20 flex size-9 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-panel)] text-[var(--color-foreground)] shadow-[var(--shadow-menu)] transition-colors hover:bg-[var(--color-surface-hover)]"
          >
            <ArrowRight className="size-4" strokeWidth={2} />
          </button>
        </>
      ) : null}
      <div className="flex max-h-full max-w-full flex-col items-center gap-2 animate-in zoom-in-95 duration-100 motion-reduce:animate-none">
        {imageError ? (
          <span className="rounded-lg bg-[var(--color-panel)] px-3 py-2 text-ui-base text-[var(--color-foreground-subtle)]">
            {t("chat.attachments.preview.unavailable")}
          </span>
        ) : (
          <img
            key={activeItem.url}
            src={activeItem.url}
            alt={activeItem.name}
            onError={() => setImageError(true)}
            className="max-h-[82vh] max-w-[92vw] rounded-lg object-contain shadow-[var(--shadow-menu)]"
          />
        )}
        <span className="max-w-[80vw] truncate text-ui-sm text-white/80">
          {activeItem.name}
          {hasMultiple ? ` · ${activeIndex + 1} / ${items.length}` : ""}
        </span>
      </div>
    </div>,
    document.body,
  );
}

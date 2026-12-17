import { AlertTriangle, ImageIcon, LoaderCircle, X } from "lucide-react";
import { cn } from "../lib/cn.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "../lib/fileDisplay.js";
import { t } from "../i18n/messages.js";
import type { StagedAttachment } from "./useComposerAttachments.js";

/**
 * composer 顶部附件条（照 ZCode v4 `ConversationComposer` 的 `<Attachment>` 分型）。
 *
 * - 媒体（图片）：variant="grid" —— 48px 方卡（size-12 / rounded-lg / 内描边），
 *   只显示本地缩略图；上传中盖进度遮罩（ZCode 是环形百分比，Vela 无分片
 *   进度数据，保留旋转指示的等价状态）、失败盖遮罩带 `!`；
 * - 文件：variant="inline" —— h-12 横卡：36px 图标格（按扩展名出文件图标）
 *   + 文件名 + 类型标签；上传中/失败在类型行下方继续显示状态文案；
 * - 移除按钮：右上角小圆点，hover/focus 才出现（ZCode `group-hover:opacity-100`）。
 *
 * 点击媒体打开发送前画廊与 ZCode 同形态；本组件由 Composer 持有开合状态，
 * 这里只回调根索引。
 */

export function getComposerAttachmentTypeLabel(
  filename: string,
  mimeType: string,
): string {
  const leaf = filename.split(/[\\/]/u).at(-1) ?? filename;
  const dotIndex = leaf.lastIndexOf(".");
  if (dotIndex > 0 && dotIndex < leaf.length - 1) {
    return leaf.slice(dotIndex + 1).toUpperCase();
  }
  return (mimeType.split("/").at(-1) ?? mimeType).toUpperCase();
}

export function ComposerAttachmentsBar({
  items,
  onRemove,
  onOpenMedia,
}: {
  items: readonly StagedAttachment[];
  onRemove(localId: string): void;
  onOpenMedia(index: number): void;
}) {
  const mediaItems = items.filter((item) => item.kind === "image");
  return (
    <div className="flex max-w-full flex-wrap items-start gap-2">
      {items.map((item) => {
        const isMedia = item.kind === "image";
        const mediaIndex = isMedia
          ? mediaItems.findIndex((m) => m.localId === item.localId)
          : -1;
        const descriptor = resolveFileDisplayDescriptor(item.name);
        const removeButton = (
          <button
            type="button"
            aria-label={`${t("chat.attachments.remove")} ${item.name}`}
            title={t("chat.attachments.remove")}
            onMouseDown={(event) => event.preventDefault()}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onRemove(item.localId);
            }}
            className="group-hover/attachment:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 absolute right-0.5 top-0.5 z-20 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground opacity-0 shadow-[var(--shadow-panel)] transition-opacity hover:bg-primary/85"
          >
            <X className="size-2.5" strokeWidth={2.5} />
          </button>
        );
        if (isMedia) {
          return (
            <div
              key={item.localId}
              data-composer-attachment-kind="image"
              data-upload-status={item.status}
              title={item.name}
              className="group/attachment relative size-12 shrink-0 overflow-hidden rounded-lg bg-[var(--color-surface)] after:pointer-events-none after:absolute after:inset-0 after:rounded-lg after:border after:border-[var(--color-border)] after:content-['']"
            >
              <button
                type="button"
                aria-label={t("chat.attachments.preview.open")}
                title={t("chat.attachments.preview.open")}
                disabled={!item.previewUrl}
                onClick={() => {
                  if (mediaIndex >= 0) onOpenMedia(mediaIndex);
                }}
                className="block size-full cursor-pointer disabled:cursor-default"
              >
                {item.previewUrl ? (
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    className="size-full object-cover"
                  />
                ) : (
                  <span className="flex size-full items-center justify-center text-[var(--color-foreground-subtlest)]">
                    <ImageIcon className="size-4" strokeWidth={1.6} />
                  </span>
                )}
              </button>
              {item.status !== "ready" ? (
                <span
                  role={item.status === "error" ? "alert" : "status"}
                  aria-label={
                    item.status === "error"
                      ? (item.error ?? t("chat.attachments.uploadFailed"))
                      : t("chat.attachments.uploading")
                  }
                  title={
                    item.status === "error"
                      ? (item.error ?? t("chat.attachments.uploadFailed"))
                      : t("chat.attachments.uploading")
                  }
                  className="absolute inset-0 grid place-items-center rounded-lg bg-[var(--color-background)]/85 text-ui-xs font-semibold text-[var(--color-foreground)]"
                >
                  {item.status === "error" ? (
                    <span className="text-danger">!</span>
                  ) : (
                    <LoaderCircle
                      className="size-4 animate-spin"
                      strokeWidth={2}
                    />
                  )}
                </span>
              ) : null}
              {removeButton}
            </div>
          );
        }
        return (
          <div
            key={item.localId}
            data-composer-attachment-kind="file"
            data-upload-status={item.status}
            title={item.error ?? item.name}
            className={cn(
              "group/attachment relative flex h-12 w-fit max-w-full min-w-0 shrink-0 items-center gap-2 rounded-lg border bg-[var(--color-surface)] p-1.5 pr-6 hover:bg-[var(--color-surface-hover)]",
              item.status === "error"
                ? "border-[var(--color-danger)]/40"
                : "border-[var(--color-border)]",
            )}
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-[var(--color-background)]">
              {item.status === "uploading" ? (
                <LoaderCircle
                  className="size-4 animate-spin text-[var(--color-foreground-subtle)]"
                  strokeWidth={1.8}
                />
              ) : (
                <FileDisplayIcon
                  src={descriptor.fileIconSrc}
                  size={16}
                  className="size-4 shrink-0"
                />
              )}
            </span>
            <span className="min-w-0 max-w-40 flex-1">
              <span className="block truncate text-ui-base font-medium text-[var(--color-foreground)]">
                {item.name}
              </span>
              <span
                className={cn(
                  "block truncate text-ui-sm font-normal",
                  item.status === "error"
                    ? "text-[var(--color-danger)]"
                    : "text-[var(--color-foreground-subtle)]",
                )}
              >
                {item.status === "error"
                  ? item.error
                  : getComposerAttachmentTypeLabel(item.name, item.mediaType)}
              </span>
            </span>
            {item.status === "uploading" ? (
              <span
                role="status"
                title={t("chat.attachments.uploading")}
                className="max-w-28 shrink-0 truncate text-ui-sm font-normal text-[var(--color-foreground-subtle)]"
              >
                {t("chat.attachments.uploading")}
              </span>
            ) : null}
            {item.status === "error" ? (
              <AlertTriangle
                className="size-3.5 shrink-0 text-[var(--color-danger)]"
                strokeWidth={1.8}
                aria-hidden="true"
              />
            ) : null}
            {removeButton}
          </div>
        );
      })}
    </div>
  );
}

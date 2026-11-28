import { useEffect, useState } from "react";
import { FileText, ImageIcon } from "lucide-react";
import { formatAttachmentSize, type ChatAttachmentRef } from "@vela/shared";
import { useVelaServices } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";

/**
 * 用户消息附件（照 ZCode `ConversationRowView` 的 UserInputAttachmentList 裁剪）。
 *
 * 行里只有引用元数据：图片按需从附件服务读回 data URL 显示缩略图，
 * 文本文件显示文件名与大小的 pill。ZCode 还提供点开大图 / 文本预览 / PDF，
 * 这些预览面依赖独立预览服务，Vela 一期只做只读缩略。
 */
export function UserInputAttachments({
  attachments,
}: {
  attachments: readonly ChatAttachmentRef[];
}) {
  const { attachmentService } = useVelaServices();
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});

  const imageAttachments = attachments.filter((attachment) => attachment.kind === "image");
  const fileAttachments = attachments.filter((attachment) => attachment.kind !== "image");

  useEffect(() => {
    let cancelled = false;
    for (const attachment of imageAttachments) {
      if (thumbnails[attachment.id]) continue;
      void attachmentService
        .read({ attachmentId: attachment.id, mediaType: attachment.mediaType })
        .then(({ dataUrl }) => {
          if (cancelled) return;
          setThumbnails((current) =>
            current[attachment.id] ? current : { ...current, [attachment.id]: dataUrl },
          );
        })
        .catch(() => {
          // 附件文件缺失时保留占位图标，不打断整行渲染（ZCode 同向处理）。
        });
    }
    return () => {
      cancelled = true;
    };
    // thumbnails 只增不改；把它放进 deps 会因一次加载触发下一轮已缓存判断。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachmentService, attachments]);

  if (attachments.length === 0) return null;

  return (
    <div className="flex max-w-full flex-col items-end gap-2">
      {imageAttachments.length > 0 ? (
        <div className="flex max-w-full flex-wrap justify-end gap-2">
          {imageAttachments.map((attachment) => (
            <div
              key={attachment.id}
              title={attachment.name}
              className="overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)]"
            >
              {thumbnails[attachment.id] ? (
                <img
                  src={thumbnails[attachment.id]}
                  alt={attachment.name || t("chat.attachments.image")}
                  className="max-h-48 max-w-64 object-contain"
                />
              ) : (
                <span className="flex size-20 items-center justify-center text-[var(--color-foreground-subtlest)]">
                  <ImageIcon className="size-5" strokeWidth={1.6} />
                </span>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {fileAttachments.length > 0 ? (
        <div className="flex max-w-full flex-wrap justify-end gap-2">
          {fileAttachments.map((attachment) => (
            <span
              key={attachment.id}
              title={attachment.name}
              className="flex max-w-64 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-ui-sm text-[var(--color-foreground)]"
            >
              <FileText
                className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
                strokeWidth={1.8}
              />
              <span className="min-w-0 truncate">{attachment.name}</span>
              <span className="shrink-0 text-ui-xs text-[var(--color-foreground-subtlest)]">
                {formatAttachmentSize(attachment.sizeBytes)}
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

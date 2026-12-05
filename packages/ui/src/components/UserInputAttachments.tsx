import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, ImageIcon, LoaderCircle } from "lucide-react";
import type { ChatAttachmentRef } from "@vela/shared";
import { useDismissOnApprovalNavigation, useVelaServices } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";

/**
 * 用户消息附件（照 ZCode `ConversationRowView` 的 `UserInputAttachmentList`）。
 *
 * - 图片：80×80 缩略图卡（size-20 / rounded-xl / 内描边），点击打开大图预览；
 * - 文本文件：圆角 pill（图标 + 文件名），点击按需读取并预览正文；
 * - 行里只有引用元数据，字节在打开时才经附件服务读取。
 *
 * 与 ZCode 的差异：Vela 一期只有图片与文本附件，因此没有视频首帧、PDF、
 * 音频与左右切换的 gallery；预览是单张 lightbox，不是媒体画廊。
 */

type PreviewState =
  | { kind: "image"; name: string; url: string }
  | { kind: "text"; name: string; status: "loading" | "error" }
  | { kind: "text"; name: string; status: "ready"; content: string };

export function UserInputAttachments({
  attachments,
}: {
  attachments: readonly ChatAttachmentRef[];
}) {
  const { attachmentService } = useVelaServices();
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewState | null>(null);
  useDismissOnApprovalNavigation(preview !== null, () => setPreview(null));
  const [imageError, setImageError] = useState(false);

  const imageAttachments = attachments.filter(
    (attachment) => attachment.kind === "image",
  );
  const fileAttachments = attachments.filter(
    (attachment) => attachment.kind !== "image",
  );

  useEffect(() => {
    let cancelled = false;
    for (const attachment of imageAttachments) {
      if (thumbnails[attachment.id]) continue;
      void attachmentService
        .read({ attachmentId: attachment.id, mediaType: attachment.mediaType })
        .then(({ dataUrl }) => {
          if (cancelled) return;
          setThumbnails((current) =>
            current[attachment.id]
              ? current
              : { ...current, [attachment.id]: dataUrl },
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

  useEffect(() => {
    if (!preview) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPreview(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [preview]);

  async function openTextPreview(attachment: ChatAttachmentRef): Promise<void> {
    const pending: PreviewState = { kind: "text", name: attachment.name, status: "loading" };
    setPreview(pending);
    try {
      const { dataUrl } = await attachmentService.read({
        attachmentId: attachment.id,
        mediaType: attachment.mediaType,
      });
      const content = decodeDataUrlText(dataUrl);
      // 关闭或切换附件后，之前的读请求仍可能返回，只更新发起请求的那次预览。
      setPreview((current) => current === pending ? { ...pending, status: "ready", content } : current);
    } catch {
      setPreview((current) => current === pending ? { ...pending, status: "error" } : current);
    }
  }

  if (attachments.length === 0) return null;

  return (
    <div className="flex max-w-full flex-col items-end gap-2">
      {imageAttachments.length > 0 ? (
        <div className="flex max-w-full flex-wrap justify-end gap-2">
          {imageAttachments.map((attachment) => {
            const thumbnail = thumbnails[attachment.id];
            return (
              <button
                key={attachment.id}
                type="button"
                title={attachment.name}
                aria-label={t("chat.attachments.preview.open")}
                onClick={() => {
                  if (!thumbnail) return;
                  setImageError(false);
                  setPreview({
                    kind: "image",
                    name: attachment.name,
                    url: thumbnail,
                  });
                }}
                className="relative size-20 cursor-pointer overflow-hidden rounded-xl bg-[var(--color-surface)] p-0 transition-colors after:pointer-events-none after:absolute after:inset-0 after:rounded-xl after:border after:border-[var(--color-border)] after:content-[''] hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)]"
              >
                {thumbnail ? (
                  <img
                    src={thumbnail}
                    alt={attachment.name || t("chat.attachments.image")}
                    className="size-full object-cover"
                  />
                ) : (
                  <span className="flex size-full items-center justify-center text-[var(--color-foreground-subtlest)]">
                    <ImageIcon className="size-5" strokeWidth={1.6} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ) : null}
      {fileAttachments.length > 0 ? (
        <div className="flex max-w-full flex-wrap justify-end gap-2">
          {fileAttachments.map((attachment) => (
            <button
              key={attachment.id}
              type="button"
              title={attachment.name}
              onClick={() => void openTextPreview(attachment)}
              className="flex max-w-full items-center gap-1.5 rounded-full bg-[var(--color-surface)] px-3 py-1.5 text-ui-base text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)]"
            >
              <FileText
                className="size-4 shrink-0 text-[var(--color-foreground-subtle)]"
                strokeWidth={1.8}
              />
              <span className="max-w-40 min-w-0 truncate font-medium">
                {attachment.name}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {preview
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={preview.name}
              className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--color-overlay)] p-6 animate-in fade-in-0 duration-100"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setPreview(null);
              }}
            >
              {preview.kind === "image" ? (
                <div className="flex max-h-full max-w-full flex-col items-center gap-2">
                  {imageError ? (
                    <span className="rounded-lg bg-[var(--color-panel)] px-3 py-2 text-ui-base text-[var(--color-foreground-subtle)]">
                      {t("chat.attachments.preview.unavailable")}
                    </span>
                  ) : (
                    <img
                      src={preview.url}
                      alt={preview.name}
                      onError={() => setImageError(true)}
                      className="max-h-[82vh] max-w-[92vw] rounded-lg object-contain shadow-[var(--shadow-menu)]"
                    />
                  )}
                  <span className="max-w-[80vw] truncate text-ui-sm text-white/80">
                    {preview.name}
                  </span>
                </div>
              ) : (
                <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-menu)]">
                  <div className="flex h-10 flex-none items-center gap-2 border-b border-[var(--color-border)] px-3">
                    <FileText
                      className="size-4 shrink-0 text-[var(--color-foreground-subtle)]"
                      strokeWidth={1.8}
                    />
                    <span className="min-w-0 flex-1 truncate text-ui-base font-medium">
                      {preview.name}
                    </span>
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto p-3">
                    {preview.status === "loading" ? (
                      <span className="flex items-center gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
                        <LoaderCircle
                          className="size-3.5 animate-spin"
                          strokeWidth={2}
                        />
                        {t("chat.attachments.preview.loadingText")}
                      </span>
                    ) : preview.status === "error" ? (
                      <span className="text-ui-base text-[var(--color-danger)]">
                        {t("chat.attachments.preview.unavailableText")}
                      </span>
                    ) : (
                      <pre className="whitespace-pre-wrap break-words font-mono text-ui-sm text-[var(--color-foreground)] select-text">
                        {preview.status === "ready" && preview.content}
                      </pre>
                    )}
                  </div>
                </div>
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/** data URL → UTF-8 文本。图片同样走 base64，不能直接 decodeURIComponent。 */
export function decodeDataUrlText(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return dataUrl;
  const meta = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  if (!meta.includes(";base64")) return decodeURIComponent(body);
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new TextDecoder().decode(bytes);
}

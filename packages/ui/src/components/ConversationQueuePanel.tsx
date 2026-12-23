import { ArrowUpFromLine, ChevronDown, ChevronUp, Paperclip, Pencil, Trash2 } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { cn } from "../lib/cn.js";
import { CONVERSATION_CONTENT_WIDTH_CLASS_NAME } from "../lib/conversationLayout.js";
import { Button } from "./ui/button.js";
import { t } from "../i18n/messages.js";

/**
 * 待发送消息队列（composer 上方的队列面板）。
 *
 * 对齐 ZCode `v4/ConversationQueuePanel.tsx` 的可见部分：面板挂在 composer
 * 顶部（`rounded-t-2xl` + `-mb-7 pb-7` 让列表与输入卡共用一条上边缘）、
 * 每行是「排序 + 文本 + 立即 + 编辑 + 删除」，暂停时顶部给横幅与「继续」入口。
 * 外层与 Composer 共用同一条内容列（`max-w-6xl` + `px-2`），避免面板比输入卡宽出
 * 一圈在圆角处露出耳朵。
 *
 * 未实现的 ZCode 能力（不伪造入口）：
 * - 拖拽排序（dnd-kit）：用上移/下移按钮表达同一 reorder 命令，保持零新依赖；
 * - 多窗口编辑锁（Vela 单窗口，editQueueItem 不带 editorId/CAS）。
 */
export function ConversationQueuePanel() {
  const queue = useVelaStore((state) => state.queue);
  const removeQueuedItem = useVelaStore((state) => state.removeQueuedItem);
  const sendQueuedNow = useVelaStore((state) => state.sendQueuedNow);
  const resumeQueue = useVelaStore((state) => state.resumeQueue);
  const startQueueEdit = useVelaStore((state) => state.startQueueEdit);
  const reorderQueuedItem = useVelaStore((state) => state.reorderQueuedItem);

  // 队列为空时不占位：面板只在有排队输入时出现（ZCode 同规则）。
  if (queue.items.length === 0) return null;

  return (
    <div className={cn("mx-auto w-full px-2", CONVERSATION_CONTENT_WIDTH_CLASS_NAME)}>
      <div className="relative z-0 -mb-7 w-full overflow-hidden rounded-t-2xl border-[0.5px] border-border bg-surface p-1 pb-7 backdrop-blur-md animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none">
        {!queue.autoDrain ? (
          <div className="mb-1 flex min-h-10 items-center gap-3 rounded-xl border border-[var(--color-border)]/70 bg-card px-3 py-2 text-ui-base text-[var(--color-foreground)]">
            <span className="min-w-0 flex-1">
              {t(`chat.queue.paused.${queue.pauseReason ?? "manual"}`)}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("chat.queue.resume.description")}
              title={t("chat.queue.resume.description")}
              className="shrink-0 text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]"
              onClick={() => void resumeQueue()}
            >
              {t("chat.queue.resume")}
            </Button>
          </div>
        ) : null}
        <ul className="space-y-0.5">
          {queue.items.map((item, index) => {
            const previous = queue.items[index - 1];
            const next = queue.items[index + 1];
            const afterNext = queue.items[index + 2];
            const promoting = item.state === "promoting";
            return (
              <li
                key={item.queueItemId}
                className="group/queue-item relative flex items-center gap-2 rounded-xl px-1.5 py-1 pr-1 transition-colors hover:bg-hover/30"
              >
                {/* 排序入口放在行首，对应 ZCode 的拖拽把手位置；右侧留给立即发送/编辑/删除。 */}
                <span className="flex shrink-0 items-center">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("chat.queue.moveUp")}
                    title={t("chat.queue.moveUp")}
                    disabled={promoting || previous?.state !== "queued"}
                    className="text-[var(--color-foreground-subtlest)]"
                    onClick={() =>
                      void reorderQueuedItem(item.queueItemId, previous?.queueItemId ?? null)
                    }
                  >
                    <ChevronUp className="size-3.5" strokeWidth={1.8} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("chat.queue.moveDown")}
                    title={t("chat.queue.moveDown")}
                    disabled={promoting || next === undefined}
                    className="text-[var(--color-foreground-subtlest)]"
                    onClick={() =>
                      void reorderQueuedItem(item.queueItemId, afterNext?.queueItemId ?? null)
                    }
                  >
                    <ChevronDown className="size-3.5" strokeWidth={1.8} />
                  </Button>
                </span>
                <span
                  className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-ui-base text-[var(--color-foreground)]"
                  title={item.text}
                >
                  {item.attachments && item.attachments.length > 0 ? (
                    <span
                      className="flex shrink-0 items-center gap-0.5 text-[var(--color-foreground-subtlest)]"
                      title={t("chat.composer.attachment")}
                    >
                      <Paperclip className="size-3.5" strokeWidth={1.8} />
                      <span className="text-ui-xs">{item.attachments.length}</span>
                    </span>
                  ) : null}
                  <span className="min-w-0 truncate">
                    {item.text || (item.attachments?.length ? t("chat.composer.attachment") : "")}
                  </span>
                </span>
                <Button
                  variant="secondary"
                  size="md"
                  className="shrink-0 gap-1.5"
                  disabled={promoting}
                  onClick={() => void sendQueuedNow(item.queueItemId)}
                >
                  <ArrowUpFromLine className="size-3.5" />
                  {promoting ? t("chat.queue.promoting") : t("chat.queue.sendNow")}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-md"
                  aria-label={t("chat.queue.edit")}
                  title={t("chat.queue.edit")}
                  disabled={promoting}
                  onClick={() => startQueueEdit(item.queueItemId, item.text)}
                >
                  <Pencil className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-md"
                  aria-label={t("chat.queue.remove")}
                  title={t("chat.queue.remove")}
                  disabled={promoting}
                  onClick={() => void removeQueuedItem(item.queueItemId)}
                >
                  <Trash2 className="size-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
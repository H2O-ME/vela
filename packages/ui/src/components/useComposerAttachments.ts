import { useEffect, useRef, useState } from "react";
import {
  CHAT_ATTACHMENT_LIMITS,
  inferAttachmentMediaType,
  resolveAttachmentKind,
  type ChatAttachmentKind,
  type ChatAttachmentRef,
} from "@vela/shared";
import { useVelaServices } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import { toast } from "./ui/toast.js";

/**
 * composer 附件采集与上传（照 ZCode `useComposerAttachments` 的职责裁剪）。
 *
 * ZCode 的版本包含远端暂存、换代重传、跨 scope 迁移与队列冻结；Vela 单机
 * 直接把文件内容交给 Host 附件服务落盘，因此这里只保留：
 * - 选择（hidden file input）/ 拖放 / 粘贴共用同一个 `acceptFiles`；
 * - 逐项上传并维护 uploading → ready / error 状态；
 * - 发送成功后按引用清空（失败保留，用户可重试或移除）。
 *
 * 附件状态是 composer 局部状态：切会话时清空（ZCode 也按 scope 隔离），
 * 不让 A 会话的附件泄漏到 B 会话。
 */

export interface StagedAttachment {
  localId: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
  kind: ChatAttachmentKind;
  status: "uploading" | "ready" | "error";
  error?: string;
  /** 上传完成后的稳定引用。 */
  ref?: ChatAttachmentRef;
  /** 图片本地预览 objectURL。 */
  previewUrl?: string;
}

let stagedCounter = 0;

function nextLocalId(): string {
  stagedCounter += 1;
  return `staged_${stagedCounter}`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("attachment.read-failed"));
        return;
      }
      const commaIndex = result.indexOf(",");
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("attachment.read-failed"));
    reader.readAsDataURL(file);
  });
}

export interface ComposerAttachmentsApi {
  items: StagedAttachment[];
  uploading: boolean;
  hasAttachments: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  openPicker(): void;
  handleInputChange(event: React.ChangeEvent<HTMLInputElement>): void;
  acceptFiles(files: readonly File[]): void;
  remove(localId: string): void;
  /** 发送成功后调用：清掉已上传成功的项，保留失败项供用户处理。 */
  clearSent(refs: readonly ChatAttachmentRef[]): void;
  /** 切换会话/项目时清空全部（附件是 composer 局部状态，不跨 scope 继承）。 */
  clearAll(): void;
  /** 已就绪的引用（发送时冻结）。 */
  readyRefs(): ChatAttachmentRef[];
}

export function useComposerAttachments({ disabled }: { disabled: boolean }): ComposerAttachmentsApi {
  const { attachmentService } = useVelaServices();
  const [items, setItems] = useState<StagedAttachment[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemsRef = useRef<StagedAttachment[]>([]);
  itemsRef.current = items;
  useEffect(() => () => {
    for (const item of itemsRef.current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
  }, []);

  function patchItem(localId: string, patch: Partial<StagedAttachment>): void {
    setItems((current) =>
      current.map((item) => (item.localId === localId ? { ...item, ...patch } : item)),
    );
  }

  async function upload(item: StagedAttachment, file: File): Promise<void> {
    try {
      const dataBase64 = await readFileAsBase64(file);
      const ref = await attachmentService.put({
        name: item.name,
        mediaType: item.mediaType,
        dataBase64,
      });
      patchItem(item.localId, { status: "ready", ref });
    } catch {
      // Host 侧拒绝（类型/大小）与读取失败都归为可重试错误；文案不区分内部错误码。
      patchItem(item.localId, { status: "error", error: t("chat.attachments.uploadFailed") });
    }
  }

  function acceptFiles(files: readonly File[]): void {
    if (disabled || files.length === 0) return;

    const current = itemsRef.current;
    const remainingSlots = CHAT_ATTACHMENT_LIMITS.maxCount - current.length;
    if (remainingSlots <= 0) {
      // 超限不再静默丢弃：照 ZCode `showAttachmentLimitWarning` 给一条
      // 非阻塞警告（dedupeKey 防连选堆叠）。
      toast(
        t("chat.attachments.limitExceeded", {
          max: String(CHAT_ATTACHMENT_LIMITS.maxCount),
        }),
        {
          variant: "warning",
          dedupeKey: "chat-attachments-limit",
          dismissLabel: t("chat.attachments.dismiss"),
        },
      );
      return;
    }
    if (files.length > remainingSlots) {
      toast(
        t("chat.attachments.limitExceeded", {
          max: String(CHAT_ATTACHMENT_LIMITS.maxCount),
        }),
        {
          variant: "warning",
          dedupeKey: "chat-attachments-limit",
          dismissLabel: t("chat.attachments.dismiss"),
        },
      );
    }

    const accepted: Array<{ item: StagedAttachment; file: File }> = [];
    for (const file of files.slice(0, remainingSlots)) {
      const mediaType = inferAttachmentMediaType(file.name, file.type);
      const kind = resolveAttachmentKind(file.name, mediaType);
      const localId = nextLocalId();
      if (!kind) {
        accepted.push({
          item: {
            localId,
            name: file.name,
            mediaType,
            sizeBytes: file.size,
            kind: "text",
            status: "error",
            error: t("chat.attachments.unsupportedType"),
          },
          file,
        });
        continue;
      }
      const maxBytes =
        kind === "image"
          ? CHAT_ATTACHMENT_LIMITS.maxImageBytes
          : CHAT_ATTACHMENT_LIMITS.maxTextBytes;
      if (file.size > maxBytes) {
        accepted.push({
          item: {
            localId,
            name: file.name,
            mediaType,
            sizeBytes: file.size,
            kind,
            status: "error",
            error: t("chat.attachments.tooLarge"),
          },
          file,
        });
        continue;
      }
      accepted.push({
        item: {
          localId,
          name: file.name,
          mediaType,
          sizeBytes: file.size,
          kind,
          status: "uploading",
          ...(kind === "image" ? { previewUrl: URL.createObjectURL(file) } : {}),
        },
        file,
      });
    }

    if (accepted.length === 0) return;
    setItems((previous) => [...previous, ...accepted.map((entry) => entry.item)]);
    const uploadable = accepted.filter((entry) => entry.item.status === "uploading");
    void Promise.all(uploadable.map((entry) => upload(entry.item, entry.file)));
  }

  function openPicker(): void {
    if (disabled) return;
    inputRef.current?.click();
  }

  function handleInputChange(event: React.ChangeEvent<HTMLInputElement>): void {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    acceptFiles(files);
  }

  function remove(localId: string): void {
    const target = itemsRef.current.find((item) => item.localId === localId);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    setItems((current) => current.filter((item) => item.localId !== localId));
  }

  function clearSent(refs: readonly ChatAttachmentRef[]): void {
    const ids = new Set(refs.map((ref) => ref.id));
    for (const item of itemsRef.current) {
      if (item.ref && ids.has(item.ref.id) && item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setItems((current) => current.filter((item) => !item.ref || !ids.has(item.ref.id)));
  }

  function readyRefs(): ChatAttachmentRef[] {
    const refs: ChatAttachmentRef[] = [];
    for (const item of itemsRef.current) {
      if (item.status === "ready" && item.ref) refs.push(item.ref);
    }
    return refs;
  }

  function clearAll(): void {
    for (const item of itemsRef.current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setItems([]);
  }

  return {
    items,
    uploading: items.some((item) => item.status === "uploading"),
    hasAttachments: items.length > 0,
    inputRef,
    openPicker,
    handleInputChange,
    acceptFiles,
    remove,
    clearSent,
    clearAll,
    readyRefs,
  };
}

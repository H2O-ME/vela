import { useEffect, useRef } from "react";
import {
  CHAT_ATTACHMENT_LIMITS,
  inferAttachmentMediaType,
  resolveAttachmentKind,
  type ChatAttachmentRef,
} from "@vela/shared";
import { useVelaServices } from "../store/StoreProvider.js";
import { useComposerAttachmentsStore, revokeStagedPreview, type StagedAttachmentItem } from "../store/composerAttachmentsStore.js";
import { composerScopeKey } from "../lib/composerDrafts.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import { toast } from "./ui/toast.js";

/**
 * composer 附件采集与上传（照 ZCode `useComposerAttachments` 的职责裁剪）。
 *
 * 状态所有者是 `store/composerAttachmentsStore`（按 scopeKey 分桶，审计 A4）：
 * 本 hook 只做文件采集、上传编排与当前桶的订阅。切会话/项目时 items 自动换桶，
 * 不再依赖调用方手写 clearAll 防串话；发送成功后显式 clearSent 只清已发项。
 *
 * - 选择（hidden file input）/ 拖放 / 粘贴共用同一个 `acceptFiles`；
 * - 逐项上传并维护 uploading → ready / error 状态；
 * - 文件内容仍经 Host 附件服务落盘，本 hook 不持有字节。
 */

export type StagedAttachment = StagedAttachmentItem;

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
  /** 已就绪的引用（发送时冻结）。 */
  readyRefs(): ChatAttachmentRef[];
}

const NO_SESSION_SCOPE = "__no_session__";

/** 空桶单例：选择器必须返回稳定引用，否则 useSyncExternalStore 每次渲染都判定快照变化、陷入嵌套更新。 */
const EMPTY_STAGED_ITEMS: StagedAttachment[] = [];

export function useComposerAttachments({ disabled }: { disabled: boolean }): ComposerAttachmentsApi {
  const { attachmentService } = useVelaServices();
  const inputRef = useRef<HTMLInputElement | null>(null);
  // 当前桶：与草稿同源的 scopeKey；无会话无项目时用哨兵桶（不跨会话继承）。
  const scopeKey = useVelaStore((state) => composerScopeKey(state) ?? NO_SESSION_SCOPE);
  const items = useComposerAttachmentsStore(
    (state) => state.byScope[scopeKey] ?? EMPTY_STAGED_ITEMS,
  );
  const setScopeItems = useComposerAttachmentsStore((state) => state.setScopeItems);
  const patchItemInStore = useComposerAttachmentsStore((state) => state.patchItem);
  const removeItemInStore = useComposerAttachmentsStore((state) => state.removeItem);
  const clearSentInScope = useComposerAttachmentsStore((state) => state.clearSentInScope);

  // itemsRef 供闭包读当前桶最新值（上传回调、remove 的 revoke 都走它），避免陈旧闭包。
  const itemsRef = useRef<StagedAttachment[]>([]);
  itemsRef.current = items;

  // 卸载时回收当前桶全部 objectURL（切桶不清：桶可能切回，URL 仍有效）。
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  useEffect(() => () => {
    const byScope = useComposerAttachmentsStore.getState().byScope;
    const currentScope = scopeKeyRef.current;
    for (const item of byScope[currentScope] ?? []) revokeStagedPreview(item);
  }, []);

  function patchItem(localId: string, patch: Partial<StagedAttachment>): void {
    patchItemInStore(scopeKey, localId, patch);
  }

  async function upload(item: StagedAttachment, file: File, uploadScope: string): Promise<void> {
    try {
      const dataBase64 = await readFileAsBase64(file);
      const ref = await attachmentService.put({
        name: item.name,
        mediaType: item.mediaType,
        dataBase64,
      });
      patchItemInStore(uploadScope, item.localId, { status: "ready", ref });
    } catch {
      // Host 侧拒绝（类型/大小）与读取失败都归为可重试错误；文案不区分内部错误码。
      patchItemInStore(uploadScope, item.localId, {
        status: "error",
        error: t("chat.attachments.uploadFailed"),
      });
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
    setScopeItems(scopeKey, [
      ...itemsRef.current,
      ...accepted.map((entry) => entry.item),
    ]);
    const uploadable = accepted.filter((entry) => entry.item.status === "uploading");
    void Promise.all(uploadable.map((entry) => upload(entry.item, entry.file, scopeKey)));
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
    revokeStagedPreview(target);
    removeItemInStore(scopeKey, localId);
  }

  function clearSent(refs: readonly ChatAttachmentRef[]): void {
    const ids = new Set(refs.map((ref) => ref.id));
    for (const item of itemsRef.current) {
      if (item.ref && ids.has(item.ref.id)) revokeStagedPreview(item);
    }
    clearSentInScope(scopeKey, refs);
  }

  function readyRefs(): ChatAttachmentRef[] {
    const refs: ChatAttachmentRef[] = [];
    for (const item of itemsRef.current) {
      if (item.status === "ready" && item.ref) refs.push(item.ref);
    }
    return refs;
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
    readyRefs,
  };
}

import { create } from "zustand";
import type { ChatAttachmentRef } from "@vela/shared";

/**
 * Composer 附件 staging 状态（照 ZCode `store/composerAttachmentUploadStore`）。
 *
 * 为什么要有独立 store：附件是跨会话隔离的 composer 局部状态，但状态所有者
 * 必须是这个 store 而不是某个组件的 `useState`——组件复用/切换会话时若漏调一次
 * 手写 `clearAll()`，A 会话的引用会带进 B 会话（审计 A4）。按 `scopeKey`
 * （与草稿同形的 `session:<id>` / `draft:<projectId>`）分桶存放，组件只按
 * 当前 scope 订阅自己那一桶，切 scope 自动换桶、不串话；旧桶在切回时仍可恢复
 * （与草稿「切回来还在」的语义一致），发送成功显式清桶。
 *
 * 只存展示与发送所需的暂存项；文件内容本身仍走 Host 附件服务，本 store
 * 不持有字节。
 */
export interface StagedAttachmentItem {
  localId: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
  kind: "image" | "text";
  status: "uploading" | "ready" | "error";
  error?: string;
  /** 上传完成后的稳定引用。 */
  ref?: ChatAttachmentRef;
  /** 图片本地预览 objectURL（切桶/移除/发送时须 revoke，见 hook）。 */
  previewUrl?: string;
}

interface ComposerAttachmentsState {
  byScope: Record<string, StagedAttachmentItem[]>;
  setScopeItems(scopeKey: string, items: StagedAttachmentItem[]): void;
  patchItem(scopeKey: string, localId: string, patch: Partial<StagedAttachmentItem>): void;
  removeItem(scopeKey: string, localId: string): void;
  clearScope(scopeKey: string): void;
  clearSentInScope(scopeKey: string, refs: readonly ChatAttachmentRef[]): void;
}

export const useComposerAttachmentsStore = create<ComposerAttachmentsState>(
  (set) => ({
    byScope: {},
    setScopeItems: (scopeKey, items) =>
      set((state) => ({
        byScope: { ...state.byScope, [scopeKey]: items },
      })),
    patchItem: (scopeKey, localId, patch) =>
      set((state) => {
        const current = state.byScope[scopeKey];
        if (!current) return state;
        return {
          byScope: {
            ...state.byScope,
            [scopeKey]: current.map((item) =>
              item.localId === localId ? { ...item, ...patch } : item,
            ),
          },
        };
      }),
    removeItem: (scopeKey, localId) =>
      set((state) => {
        const current = state.byScope[scopeKey];
        if (!current) return state;
        return {
          byScope: {
            ...state.byScope,
            [scopeKey]: current.filter((item) => item.localId !== localId),
          },
        };
      }),
    clearScope: (scopeKey) =>
      set((state) => {
        if (!(scopeKey in state.byScope)) return state;
        const { [scopeKey]: _removed, ...rest } = state.byScope;
        return { byScope: rest };
      }),
    clearSentInScope: (scopeKey, refs) => {
      const ids = new Set(refs.map((ref) => ref.id));
      if (ids.size === 0) return;
      set((state) => {
        const current = state.byScope[scopeKey];
        if (!current) return state;
        return {
          byScope: {
            ...state.byScope,
            [scopeKey]: current.filter(
              (item) => !item.ref || !ids.has(item.ref.id),
            ),
          },
        };
      });
    },
  }),
);

/** objectURL 释放集中一处（切桶不清、移除/发送/卸载时回收，防泄漏）。 */
export function revokeStagedPreview(item: StagedAttachmentItem | undefined): void {
  if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
}

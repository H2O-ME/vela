import type { ChatAttachmentRef } from "@vela/shared";
import type { IAttachmentService } from "#src/attachment/contract.js";
import type { AttachmentStore } from "#src/attachment-store.js";

/**
 * AttachmentService 实现：薄封装 AttachmentStore。
 *
 * 与 FileService 同构：契约只收校验过的输入，存储层负责磁盘布局；
 * 无状态、可脱离 RPC 测试。
 */
export class AttachmentService implements IAttachmentService {
  constructor(private readonly store: AttachmentStore) {}

  put(input: {
    name: string;
    mediaType: string;
    dataBase64: string;
  }): Promise<ChatAttachmentRef> {
    return this.store.put(input);
  }

  read(input: { attachmentId: string; mediaType: string }): Promise<{ dataUrl: string }> {
    return this.store.readDataUrl(input.attachmentId, input.mediaType);
  }
}

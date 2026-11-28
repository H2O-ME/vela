import type { ChatAttachmentRef } from "@vela/shared";
import { ServiceChannels } from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 附件服务契约。
 *
 * 职责对齐 ZCode 的附件服务：renderer 选中的文件内容交给 Host 落盘，
 * 换回稳定引用；UI 需要图片预览时再按引用读回 data URL。
 * 「密钥永不过 RPC」同类原则：附件字节只经 RPC 传输一次（按需），
 * 行与快照里只出现元数据。
 *
 * 与 ZCode 的差异：ZCode 的附件服务挂在远端暂存（upload 队列 + TTL）；
 * Vela 单机直接写 `<userData>/attachments/`，无上传状态机。
 */
export interface IAttachmentService {
  /** 写入一份附件（base64 传输），返回引用元数据。超限/类型不支持同步拒绝。 */
  put(input: {
    name: string;
    mediaType: string;
    dataBase64: string;
  }): Promise<ChatAttachmentRef>;

  /** 读取图片附件为 data URL（会话气泡与 composer 预览）。 */
  read(input: { attachmentId: string; mediaType: string }): Promise<{ dataUrl: string }>;
}

export const IAttachmentService = createServiceDescriptor<IAttachmentService>(
  ServiceChannels.Attachment,
);

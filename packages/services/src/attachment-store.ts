import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CHAT_ATTACHMENT_LIMITS,
  createId,
  resolveAttachmentKind,
  type ChatAttachmentRef,
} from "@vela/shared";

/**
 * 附件存储（Host 侧，落盘于 `<userData>/attachments/`）。
 *
 * 对齐 ZCode 附件服务的职责边界：composer 只持有本地 File，发送前把内容交给
 * Host 换稳定引用；消息行只存 `ChatAttachmentRef` 元数据，文件本体独立存放。
 * 这样 DB 体积与 base64 解耦，历史水合时按需读回。
 *
 * 存储布局：
 *   <attachments>/<id>.bin   原始字节
 *   <attachments>/<id>.json  元数据（name / mediaType / kind / sizeBytes）
 *
 * id 由 Host 用 `createId("att")` 生成，路径永远由 id 拼出——不把用户文件名
 * 带进路径，天然规避路径穿越。读取时仍校验 id 形态，防止被注入的 renderer
 * 传 `../` 之类的内容去碰任意文件。
 */

const ATTACHMENT_ID_PATTERN = /^att_[0-9a-f]{32}$/;

export interface AttachmentPutInput {
  name: string;
  mediaType: string;
  dataBase64: string;
}

/** runtime 历史水合只依赖这两个读能力，不依赖存储布局。 */
export interface AttachmentContentReader {
  readImageBase64(ref: ChatAttachmentRef): Promise<string | null>;
  readTextContent(ref: ChatAttachmentRef): Promise<string | null>;
}

export class AttachmentStore implements AttachmentContentReader {
  constructor(private readonly directory: string) {}

  async put(input: AttachmentPutInput): Promise<ChatAttachmentRef> {
    const name = input.name.trim();
    if (!name) throw new Error("attachment.invalid-name");
    const kind = resolveAttachmentKind(name, input.mediaType);
    if (!kind) throw new Error("attachment.unsupported-type");

    let bytes: Buffer;
    try {
      bytes = Buffer.from(input.dataBase64, "base64");
    } catch {
      throw new Error("attachment.invalid-content");
    }
    if (bytes.length === 0) throw new Error("attachment.invalid-content");
    const maxBytes =
      kind === "image" ? CHAT_ATTACHMENT_LIMITS.maxImageBytes : CHAT_ATTACHMENT_LIMITS.maxTextBytes;
    if (bytes.length > maxBytes) throw new Error("attachment.too-large");

    const mediaType = normalizeMediaType(input.mediaType, name);
    const ref: ChatAttachmentRef = {
      id: createId("att"),
      name,
      mediaType,
      sizeBytes: bytes.length,
      kind,
    };

    await mkdir(this.directory, { recursive: true });
    await writeFile(this.attachmentPath(ref.id), bytes);
    await writeFile(this.metaPath(ref.id), JSON.stringify(ref), "utf8");
    return ref;
  }

  /** UI 预览用：读出 data URL（仅图片需要，文本文件按名字展示即可）。 */
  async readDataUrl(attachmentId: string, mediaType: string): Promise<{ dataUrl: string }> {
    const bytes = await this.readBytes(attachmentId);
    return { dataUrl: `data:${mediaType};base64,${bytes.toString("base64")}` };
  }

  async readImageBase64(ref: ChatAttachmentRef): Promise<string | null> {
    try {
      const bytes = await this.readBytes(ref.id);
      return bytes.toString("base64");
    } catch {
      // 附件文件被外部删除时历史仍可读：该附件从本轮视觉输入中静默缺席，
      // 而不是让整轮水合失败（ZCode 对缺失附件的处理同向）。
      return null;
    }
  }

  async readTextContent(ref: ChatAttachmentRef): Promise<string | null> {
    try {
      const bytes = await this.readBytes(ref.id);
      if (bytes.includes(0)) return null;
      return bytes.toString("utf8");
    } catch {
      return null;
    }
  }

  private async readBytes(attachmentId: string): Promise<Buffer> {
    if (!ATTACHMENT_ID_PATTERN.test(attachmentId)) {
      throw new Error("attachment.not-found");
    }
    try {
      return await readFile(this.attachmentPath(attachmentId));
    } catch {
      throw new Error("attachment.not-found");
    }
  }

  private attachmentPath(attachmentId: string): string {
    return join(this.directory, `${attachmentId}.bin`);
  }

  private metaPath(attachmentId: string): string {
    return join(this.directory, `${attachmentId}.json`);
  }
}

/** 空 MIME 时按扩展名兜底（浏览器对 .ts/.md 常给空字符串）。 */
function normalizeMediaType(mediaType: string, name: string): string {
  const normalized = mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (normalized.length > 0) return normalized;
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "webp") return "image/webp";
  if (extension === "gif") return "image/gif";
  return "text/plain";
}

import { z } from "zod";

/**
 * 消息附件（图片多模态与文件上下文）。
 *
 * 形状对齐 ZCode 的 `ChatComposerAttachment` / `AttachmentRef`：附件在 composer
 * 里是本地文件（File + objectUrl），发送前经 Host 附件服务落盘并换取稳定引用；
 * 消息行只存引用元数据，文件本体放在 `<userData>/attachments/`。
 *
 * 与 ZCode 的差异（Vela 一期）：
 * - ZCode 支持图片 / PDF / 视频 / 音频并接入远端 attachment 服务与传输队列；
 *   Vela 只支持图片（作为 provider 视觉输入）与文本文件（内联为上下文），
 *   其余类型在客户端就拒绝，不做"传上去才发现不支持"。
 * - ZCode 远端暂存采用 60s TTL 的 upload 队列；Vela 单机直接落盘即刻可用。
 */

export const chatAttachmentKindSchema = z.enum(["image", "text"]);
export type ChatAttachmentKind = z.infer<typeof chatAttachmentKindSchema>;

export const chatAttachmentRefSchema = z.object({
  /** Host 附件服务分配的稳定 id（文件名为 `<id>.bin`）。 */
  id: z.string().min(1),
  /** 原始文件名（展示用）。 */
  name: z.string().min(1),
  /** 归一化的 MIME 类型，如 image/png、text/plain。 */
  mediaType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  kind: chatAttachmentKindSchema,
});

export type ChatAttachmentRef = z.infer<typeof chatAttachmentRefSchema>;

/**
 * 附件上限（对齐 ZCode `MAX_CHAT_ATTACHMENTS = 8`）。
 *
 * 图片上限取 10MB：ZCode 内联图片上限 20MB，但 Vela 走 MessagePort JSON-RPC
 * 传 base64（体积约 1.37 倍），20MB 会变成近 27MB 的单条消息、明显卡住主线程。
 * 文本文件要内联进 prompt，1MB 已远超合理上下文体量。
 */
export const CHAT_ATTACHMENT_LIMITS = {
  maxCount: 8,
  maxImageBytes: 10 * 1024 * 1024,
  maxTextBytes: 1024 * 1024,
} as const;

/** 图片 MIME 白名单：provider 视觉输入常见且各厂商都支持的四种。 */
export const CHAT_ATTACHMENT_IMAGE_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

/**
 * 文本类扩展名：浏览器对 .ts/.md 等常给空 MIME，又不能把二进制当文本内联，
 * 因此按扩展名兜底判定 text 类别（ZCode `inferAttachmentMimeType` 同思路）。
 */
const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "jsonc", "yaml", "yml", "toml", "xml",
  "csv", "tsv", "log", "ini", "cfg", "conf", "env",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts",
  "css", "scss", "less", "html", "htm", "vue", "svelte",
  "py", "rb", "go", "rs", "java", "kt", "kts", "c", "cc", "cpp", "h", "hpp",
  "cs", "swift", "php", "sh", "bash", "zsh", "ps1", "bat", "cmd", "sql",
  "graphql", "gql", "proto", "lua", "dart", "scala", "gradle", "cmake",
]);

export function inferAttachmentMediaType(name: string, declaredType?: string): string {
  const normalizedDeclared = declaredType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (normalizedDeclared.length > 0) return normalizedDeclared;

  const extension = name.includes(".")
    ? name.slice(name.lastIndexOf(".") + 1).toLowerCase()
    : "";
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "webp") return "image/webp";
  if (extension === "gif") return "image/gif";
  if (TEXT_EXTENSIONS.has(extension)) {
    return extension === "json" || extension === "jsonc" ? "application/json" : "text/plain";
  }
  return "application/octet-stream";
}

/** 按 MIME 与扩展名归类；null 表示当前不支持的类型。 */
export function resolveAttachmentKind(
  name: string,
  mediaType: string,
): ChatAttachmentKind | null {
  const normalized = mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if ((CHAT_ATTACHMENT_IMAGE_MEDIA_TYPES as readonly string[]).includes(normalized)) {
    return "image";
  }
  if (normalized.startsWith("text/") || normalized === "application/json") {
    return "text";
  }
  const extension = name.includes(".")
    ? name.slice(name.lastIndexOf(".") + 1).toLowerCase()
    : "";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  return null;
}

/** 附件大小展示（照 ZCode `formatAttachmentSize`：B / KB / MB 一位小数）。 */
export function formatAttachmentSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return "";
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

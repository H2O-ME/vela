/** ZCode mentions/nodes/PromptMentionNode.ts 与 promptMentionDecoration.ts。 */
import {
  $applyNodeReplacement, TextNode, type EditorConfig, type NodeKey, type SerializedTextNode,
} from "lexical";
import { INLINE_FALLBACK_FILE_ICON_SRC, resolveFileDisplayDescriptor } from "../lib/fileDisplay.js";
import { commandMentionKind, MENTION_CHIP_CLASS, mentionChipClassName, type PromptMention } from "../lib/mentionChip.js";
import { formatSkillMentionDisplayLabel } from "../lib/mentionMarkdown.js";

export interface PromptMentionPayload {
  part: PromptMention;
  markdown: string;
}

type SerializedMention = SerializedTextNode & { mention: PromptMentionPayload };

// 同 ZCode mentionIconDom：图标不进入 TextNode 的子树，否则选区偏移会计入图标。
const paths = {
  goal: "M12 13V2l8 4-8 4 M20.561 10.222a9 9 0 1 1-12.55-5.29 M8.002 9.997a5 5 0 1 0 8.9 2.02",
  compact: "M15 12h-5 M15 8h-5 M19 17V5a2 2 0 0 0-2-2H4 M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3",
  command: "M21 5v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z M9 15l6-6",
  skill: "m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72 M14 7l3 3 M5 6v4 M19 14v4 M10 2v2 M7 8H3 M21 16h-4 M11 3H9",
  mention: "M12 8V4H8 M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z M2 14h2 M20 14h2 M15 13v2 M9 13v2",
};

function decorate(dom: HTMLElement, { part, markdown }: PromptMentionPayload) {
  dom.className = `prompt-mention ${MENTION_CHIP_CLASS} ${mentionChipClassName(part)}`;
  dom.dataset.mentionChip = part.type;
  dom.spellcheck = false;
  dom.title = part.type === "file" ? part.href : markdown;
  if (part.type === "file" || part.type === "directory") {
    // 图标类型由完整路径决定（label 只是文件名，推不出 .tsx/.md 的区分）。
    const { fileIconSrc } = resolveFileDisplayDescriptor("href" in part ? part.href : part.label, { kind: part.type });
    const src = new URL(fileIconSrc, document.baseURI).href;
    dom.style.setProperty("--mention-image", `url(${JSON.stringify(src)})`);
    const image = new Image();
    image.onerror = () => dom.style.setProperty("--mention-image", `url(${JSON.stringify(INLINE_FALLBACK_FILE_ICON_SRC)})`);
    image.src = src;
    return;
  }
  const icon = part.type === "command" ? commandMentionKind(part.label) : part.type;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[icon]}"/></svg>`;
  dom.style.setProperty("--mention-icon-color", "currentColor");
  dom.style.setProperty("--mention-mask", `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
}

export class PromptMentionNode extends TextNode {
  __mention: PromptMentionPayload;

  static override getType() { return "prompt-mention"; }
  static override clone(node: PromptMentionNode) {
    return new PromptMentionNode(node.__mention, node.__key);
  }
  static override importJSON(serialized: SerializedMention) {
    return $createPromptMentionNode(serialized.mention);
  }
  constructor(mention: PromptMentionPayload, key?: NodeKey) {
    const { part } = mention;
    // 与 ZCode normalizePromptMentionDisplayLabel 同语义：命令显示只保留命令名，
    // 斜杠不进显示文本（canonical 仍在 __mention.markdown 里输出 `/${label}`）；
    // capitalize 由 mentionChip 变体类负责，这里只给原文 label。
    const display =
      part.type === "skill" ? formatSkillMentionDisplayLabel(part.label) :
      part.type === "command" ? part.label.replace(/^\/+/, "") :
      part.type === "mention" ? `@${part.label}` : part.label;
    super(display, key);
    this.__mention = mention;
  }
  override createDOM(config: EditorConfig) {
    const dom = super.createDOM(config);
    decorate(dom, this.__mention);
    return dom;
  }
  override updateDOM(previous: this, dom: HTMLElement, config: EditorConfig) {
    const changed = previous.__mention !== this.__mention;
    if (changed) decorate(dom, this.__mention);
    return changed || super.updateDOM(previous, dom, config);
  }
  override exportJSON(): SerializedMention {
    return { ...super.exportJSON(), type: "prompt-mention", version: 1, mention: this.__mention };
  }
  getMarkdown() { return this.getLatest().__mention.markdown; }
  override isTextEntity() { return true; }
  override canInsertTextBefore() { return false; }
  override canInsertTextAfter() { return false; }
}

export function $isPromptMentionNode(node: unknown): node is PromptMentionNode {
  return node instanceof PromptMentionNode;
}

export function $createPromptMentionNode(payload: PromptMentionPayload) {
  return $applyNodeReplacement(new PromptMentionNode(payload).setMode("token"));
}

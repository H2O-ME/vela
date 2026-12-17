// Lexical 段落与显示偏移（从 LexicalChatInput.tsx 拆出 —— 单文件 653 行超过
// architecture:check 的 600 行上限；这里只放 $-prefixed 纯编辑器函数，
// React 命令面仍归 LexicalChatInput 所有）。
//
// 坐标约定：
// - 显示文本 = Lexical getTextContent()（mention 节点是短标签，段落用 \n 叠加）；
//   编辑器内部光标、活动 token 替换都在显示坐标里算。
// - canonical 文本 = $getPromptMarkdown()（mention 节点输出原始 Markdown，
//   段落以 \n\n 分隔）；发送/复制/恢复草稿始终使用 canonical。
import {
  $createLineBreakNode, $createParagraphNode, $createTextNode, $getRoot, $getSelection,
  $isElementNode, $isLineBreakNode, $isRangeSelection, $isTextNode,
  type ElementNode, type RangeSelection, type TextNode,
} from "lexical";
import type { PromptMention } from "../lib/mentionChip.js";
import { mentionRanges } from "../lib/mentionMarkdown.js";
import {
  extractActivePromptInputTrigger,
  getActivePromptInputTokenTailLength,
  type ActivePromptInputTrigger,
} from "../lib/promptInputTriggers.js";
import { $createPromptMentionNode, $isPromptMentionNode } from "./PromptMentionNode.js";
import { $getPromptMarkdown } from "./promptSerialization.js";

export type Segment =
  | { kind: "text"; node: TextNode; display: string }
  | { kind: "mention"; node: TextNode; markdown: string }
  | { kind: "break"; node: ReturnType<typeof $createLineBreakNode> };

export function $segmentLength(segment: Segment): number {
  return segment.kind === "break" ? 1 : segment.node.getTextContent().length;
}

export function $paragraphs(): ElementNode[] {
  return $getRoot()
    .getChildren()
    .filter((child): child is ElementNode => $isElementNode(child) && !child.isInline());
}

export function $segmentsOf(paragraph: ElementNode): Segment[] {
  const segments: Segment[] = [];
  for (const child of paragraph.getChildren()) {
    if ($isLineBreakNode(child)) segments.push({ kind: "break", node: child });
    else if ($isTextNode(child)) {
      if ($isPromptMentionNode(child)) {
        segments.push({ kind: "mention", node: child, markdown: child.getMarkdown() });
      } else {
        segments.push({ kind: "text", node: child, display: child.getTextContent() });
      }
    }
  }
  return segments;
}

export function $resolveAnchor(selection: RangeSelection): { paragraphIndex: number; offset: number } | null {
  const paragraphs = $paragraphs();
  const node = selection.anchor.getNode();
  if (!node) return paragraphs.length > 0 ? { paragraphIndex: 0, offset: 0 } : null;
  if (selection.anchor.type === "element") {
    const top = node.getTopLevelElement?.() ?? node;
    const paragraphIndex = paragraphs.findIndex((child) => child.getKey() === top.getKey());
    if (paragraphIndex < 0) return { paragraphIndex: 0, offset: 0 };
    const childOffset = selection.anchor.offset;
    let offset = 0;
    for (const [index, segment] of $segmentsOf(paragraphs[paragraphIndex]!).entries()) {
      if (index < childOffset) offset += $segmentLength(segment);
      else break;
    }
    return { paragraphIndex, offset };
  }
  const top = node.getTopLevelElement?.() ?? node.getParent() ?? node;
  const paragraphIndex = paragraphs.findIndex((child) => child.getKey() === top.getKey());
  if (paragraphIndex < 0) return { paragraphIndex: 0, offset: 0 };
  let offset = 0;
  for (const segment of $segmentsOf(paragraphs[paragraphIndex]!)) {
    if (segment.kind !== "break" && segment.node.getKey() === node.getKey()) {
      offset += selection.anchor.offset;
      break;
    }
    offset += $segmentLength(segment);
  }
  return { paragraphIndex, offset };
}

export function $displayCursor(): number | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null;
  const resolved = $resolveAnchor(selection);
  if (!resolved) return null;
  let offset = resolved.offset;
  const paragraphs = $paragraphs();
  for (let index = 0; index < resolved.paragraphIndex; index += 1) {
    offset += paragraphs[index]!.getTextContent().length + 1;
  }
  return offset;
}

export function $canonicalText(): string {
  return $getPromptMarkdown();
}

export function $paragraphDisplayText(paragraphIndex: number): string {
  const paragraph = $paragraphs()[paragraphIndex];
  if (!paragraph) return "";
  return paragraph
    .getChildren()
    .map((child) => ($isLineBreakNode(child) ? "\n" : child.getTextContent()))
    .join("");
}

export function $paragraphCanonicalText(paragraphIndex: number): string {
  const paragraph = $paragraphs()[paragraphIndex];
  if (!paragraph) return "";
  return paragraph
    .getChildren()
    .map((child) => ($isPromptMentionNode(child) ? child.getMarkdown() : child.getTextContent()))
    .join("");
}

export interface ActiveTokenRange {
  paragraphIndex: number;
  displayStart: number;
  displayEnd: number;
  trigger: ActivePromptInputTrigger;
}

export function $activeTokenRange(
  selection: RangeSelection,
  candidates: readonly string[],
  expectedTrigger?: "/" | "@",
): ActiveTokenRange | null {
  const resolved = $resolveAnchor(selection);
  if (!resolved) return null;
  const before = $paragraphDisplayText(resolved.paragraphIndex).slice(0, resolved.offset);
  const active = extractActivePromptInputTrigger(before);
  if (!active) return null;
  if (expectedTrigger && active.trigger !== expectedTrigger) return null;
  const after = $paragraphDisplayText(resolved.paragraphIndex).slice(resolved.offset);
  const tail = getActivePromptInputTokenTailLength(active, after, candidates);
  const displayStart = resolved.offset - active.query.length - 1;
  return {
    paragraphIndex: resolved.paragraphIndex,
    displayStart,
    displayEnd: resolved.offset + tail,
    trigger: active,
  };
}

/** 在单个段落的显示坐标内删除范围；mention 整段命中才删除，不做半截切分。 */
export function $deleteDisplayRange(paragraphIndex: number, from: number, to: number): void {
  const paragraph = $paragraphs()[paragraphIndex];
  if (!paragraph || to <= from) return;
  let cursor = 0;
  for (const child of [...paragraph.getChildren()]) {
    const segmentLength = $isLineBreakNode(child) ? 1 : child.getTextContent().length;
    const childStart = cursor;
    const childEnd = cursor + segmentLength;
    cursor = childEnd;
    if (childEnd <= from || childStart >= to) continue;
    if ($isLineBreakNode(child)) {
      child.remove();
      continue;
    }
    if (!$isTextNode(child)) continue;
    const fullyCovered = childStart >= from && childEnd <= to;
    const partially = !fullyCovered;
    if ($isPromptMentionNode(child) && partially) continue;
    if ($isPromptMentionNode(child)) {
      child.remove();
      continue;
    }
    const localFrom = Math.max(0, from - childStart);
    const localTo = Math.min(segmentLength, to - childStart);
    const next = child.getTextContent().slice(0, localFrom) + child.getTextContent().slice(localTo);
    if (next) child.setTextContent(next);
    else child.remove();
  }
  if (paragraph.isEmpty() || paragraph.getChildrenSize() === 0) {
    paragraph.append($createTextNode(""));
  }
}

/** 把显示偏移放回选区；落在 mention/token 边界时先吸附，绝不把光标写进节点内部半截。 */
export function $setDisplayCursor(paragraphIndex: number, offset: number): void {
  const paragraphs = $paragraphs();
  const paragraph = paragraphs[paragraphIndex] ?? paragraphs[0];
  if (!paragraph) return;
  const target = Math.max(0, offset);
  let used = 0;
  const segments = $segmentsOf(paragraph);
  for (const segment of segments) {
    const length = $segmentLength(segment);
    if (segment.kind === "mention") {
      if (target <= used) {
        segment.node.select(0, 0);
        return;
      }
      if (target < used + length) {
        segment.node.select(length, length);
        return;
      }
      used += length;
      continue;
    }
    if (target <= used + length) {
      if (segment.kind === "break") {
        paragraph.selectEnd();
        return;
      }
      segment.node.select(Math.min(target - used, length), Math.min(target - used, length));
      return;
    }
    used += length;
  }
  paragraph.selectEnd();
}

export function $setCursor(displayOffset: number): void {
  const paragraphs = $paragraphs();
  let remaining = Math.max(0, displayOffset);
  for (let index = 0; index < paragraphs.length; index += 1) {
    const textLength = paragraphs[index]!.getTextContent().length;
    if (remaining <= textLength) {
      $setDisplayCursor(index, remaining);
      return;
    }
    remaining -= textLength + 1;
  }
  paragraphs[paragraphs.length - 1]?.selectEnd();
}

export function $insertMentionAtCursor(part: PromptMention, markdown: string): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
  const node = $createPromptMentionNode({ part, markdown });
  const trailing = $createTextNode(" ");
  selection.insertNodes([node, trailing]);
  trailing.selectEnd();
}

export function appendInline(
  paragraph: ReturnType<typeof $createParagraphNode>,
  value: string,
  preserveBreaks = true,
) {
  const parts = preserveBreaks ? value.split("\n") : [value];
  parts.forEach((segment, index) => {
    if (index > 0) paragraph.append($createLineBreakNode());
    if (segment) paragraph.append($createTextNode(segment));
  });
}

export function appendParagraph(paragraph: ReturnType<typeof $createParagraphNode>, value: string) {
  let cursor = 0;
  for (const range of mentionRanges(value)) {
    appendInline(paragraph, value.slice(cursor, range.start), false);
    paragraph.append($createPromptMentionNode({ part: range.part, markdown: range.canonical }));
    cursor = range.end;
  }
  appendInline(paragraph, value.slice(cursor), false);
  if (paragraph.isEmpty() || paragraph.getChildrenSize() === 0) paragraph.append($createTextNode(""));
}

export function $setEditorText(next: string) {
  const root = $getRoot();
  root.clear();
  // ZCode canonical 约定：段落以 \n\n 分隔，段落内单 \n 是 LineBreak。
  // 恢复历史/旧草稿里的单 \n 时不能逐行拆段落，否则发送会把换行翻倍。
  const paragraphs = next.length === 0 ? [""] : next.split("\n\n");
  for (const paragraphText of paragraphs) {
    const paragraph = $createParagraphNode();
    appendParagraph(paragraph, paragraphText);
    root.append(paragraph);
  }
  root.selectEnd();
}

export function $displayLength(): number {
  return $paragraphs().reduce(
    (total, paragraph, index) => total + paragraph.getTextContent().length + (index > 0 ? 1 : 0),
    0,
  );
}

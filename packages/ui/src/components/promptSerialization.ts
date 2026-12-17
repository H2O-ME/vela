// ZCode mentions/promptSerialization.ts。编辑器文本只算偏移；引用节点始终回到原始 Markdown。
import { $getCharacterOffsets, $getRoot, $isElementNode, $isTextNode, type LexicalNode, type RangeSelection } from "lexical";
import { $isPromptMentionNode } from "./PromptMentionNode.js";

export function $getPromptMarkdown(node: LexicalNode = $getRoot()): string {
  if ($isPromptMentionNode(node)) return node.getMarkdown();
  if (!$isElementNode(node)) return node.getTextContent();
  return node.getChildren()
    .map((child, index, children) =>
      $getPromptMarkdown(child) +
      ($isElementNode(child) && !child.isInline() && index < children.length - 1 ? "\n" : ""))
    .join("");
}

export function $getPromptSelectionMarkdown(selection: RangeSelection): string {
  if (selection.isCollapsed()) return "";
  const nodes = selection.getNodes();
  const [anchor, focus] = $getCharacterOffsets(selection);
  const forward = selection.anchor.isBefore(selection.focus);
  const start = forward ? anchor : focus;
  const end = forward ? focus : anchor;
  const result: string[] = [];
  let previousElement = true;
  for (const [index, node] of nodes.entries()) {
    if ($isElementNode(node) && !node.isInline()) {
      if (!previousElement) result.push("\n");
      previousElement = !node.isEmpty();
      continue;
    }
    previousElement = false;
    if (!$isTextNode(node)) { result.push(node.getTextContent()); continue; }
    let text = node.getTextContent();
    if (nodes.length === 1 && selection.anchor.type === "element" && selection.focus.type === "element" &&
      selection.anchor.offset !== selection.focus.offset) {
      // element offset 是子节点序号，不能当作字符偏移。
    } else {
      text = text.slice(index === 0 ? start : 0, index === nodes.length - 1 ? end : undefined);
    }
    if (text && $isPromptMentionNode(node)) text = node.getMarkdown();
    result.push(text);
  }
  return result.join("");
}

export function $getAtomicPromptSelection(selection: RangeSelection): RangeSelection {
  const normalized = selection.clone();
  if (normalized.isCollapsed()) return normalized;
  const start = normalized.isBackward() ? normalized.focus : normalized.anchor;
  const end = normalized.isBackward() ? normalized.anchor : normalized.focus;
  const startNode = start.getNode();
  const endNode = end.getNode();
  if (start.type === "text" && $isPromptMentionNode(startNode) && start.offset < startNode.getTextContentSize()) {
    start.set(start.key, 0, "text");
  }
  if (end.type === "text" && $isPromptMentionNode(endNode) && end.offset > 0) {
    end.set(end.key, endNode.getTextContentSize(), "text");
  }
  return normalized;
}

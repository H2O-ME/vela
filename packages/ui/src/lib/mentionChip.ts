/** ZCode mentions/mentionChip.ts。编辑态和消息气泡沿用同一字号、基线和前景色。 */
import { Goal, ScrollText, SquareSlash } from "lucide-react";
import type { MentionTextPart } from "./mentionMarkdown.js";

export type PromptMention = Exclude<MentionTextPart, { type: "text" }>;

export const MENTION_CHIP_CLASS =
  "inline-flex min-w-0 max-w-full cursor-default items-center gap-1 align-top text-ui-base font-medium leading-[inherit] wrap-anywhere";

export function mentionChipClassName(part: PromptMention): string {
  switch (part.type) {
    case "skill": return "text-skill-node-foreground";
    case "command": return "text-command-node-foreground capitalize";
    case "mention": return "text-subagent-node-foreground";
    default: return "text-file-node-foreground";
  }
}

export function commandMentionKind(value: string): "goal" | "compact" | "command" {
  switch (value.replace(/^\/+/, "").toLowerCase()) {
    case "goal":
    case "target": return "goal";
    case "compact":
    case "compress": return "compact";
    default: return "command";
  }
}

export function commandMentionIcon(value: string) {
  return { goal: Goal, compact: ScrollText, command: SquareSlash }[commandMentionKind(value)];
}

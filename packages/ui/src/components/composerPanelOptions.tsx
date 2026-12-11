import { Paperclip } from "lucide-react";
import { FileDisplayInline } from "../lib/fileDisplay.js";
import {
  filterPromptInputSuggestions,
  type PromptInputSuggestionItem,
} from "../lib/promptInputTriggers.js";
import type { SkillMentionItem } from "../lib/skillsMentionProvider.js";
import type { ComposerAssistMode, PanelOption } from "./composerAssistSections.js";

/**
 * 面板行构建（从 ComposerAssist.tsx 拆出 —— 单文件超出架构 600 行上限）。
 * 键盘序号与展示顺序同源：附件 → 主候选 → slash 技能/子智能体 → mention 技能。
 */
export function buildPanelOptions(input: {
  mode: ComposerAssistMode | null;
  attachmentAction?: { label: string };
  visibleSuggestions: PromptInputSuggestionItem[];
  filteredSkillSuggestions: PromptInputSuggestionItem[];
  filteredSubagentSuggestions: PromptInputSuggestionItem[];
  query: string;
  skillItems: SkillMentionItem[];
}): PanelOption[] {
  const {
    mode,
    attachmentAction,
    visibleSuggestions,
    filteredSkillSuggestions,
    filteredSubagentSuggestions,
    query,
    skillItems,
  } = input;
  const list: PanelOption[] = [];
  if (mode === "action" && attachmentAction) {
    list.push({
      id: "attach-files",
      label: attachmentAction.label,
      description: "",
      content: (
        <>
          <Paperclip className="size-4 shrink-0" strokeWidth={1.8} />
          <span className="truncate text-ui-base font-medium">
            {attachmentAction.label}
          </span>
        </>
      ),
      action: "attach",
    });
  }
  for (const suggestion of visibleSuggestions) {
    list.push({
      id: suggestion.id,
      label: suggestion.label,
      description: suggestion.description,
      group: mode === "slash" ? "commands" : undefined,
      content:
        mode === "slash" ? (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="max-w-[40%] truncate text-ui-base font-medium text-[var(--color-foreground)]">
              {suggestion.label}
            </span>
            <span className="min-w-0 flex-1 truncate text-ui-base text-[var(--color-foreground-subtlest)]">
              {suggestion.description}
            </span>
          </span>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="min-w-0 flex-1 truncate">
              <FileDisplayInline
                path={suggestion.value}
                options={{ showFilePath: true, iconSize: 16 }}
              />
            </span>
          </span>
        ),
      action: "suggestion",
      suggestion,
    });
  }
  if (mode === "slash") {
    for (const suggestion of filterPromptInputSuggestions(
      filteredSkillSuggestions,
      query,
    )) {
      const skillItem = skillItems.find(
        (item) => item.name === suggestion.value,
      );
      list.push({
        id: suggestion.id,
        label: suggestion.label,
        description: suggestion.description,
        group: "skills",
        content: (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="max-w-[40%] shrink-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
              {suggestion.label}
            </span>
            <span className="min-w-0 flex-1 truncate text-ui-base text-[var(--color-foreground-subtlest)]">
              {suggestion.description}
            </span>
          </span>
        ),
        action: "suggestion",
        suggestion,
        ...(skillItem ? { skill: skillItem } : {}),
      });
    }
    for (const suggestion of filterPromptInputSuggestions(
      filteredSubagentSuggestions,
      query,
    )) {
      list.push({
        id: suggestion.id,
        label: suggestion.label,
        description: suggestion.description,
        group: "subagents",
        content: (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="max-w-[40%] shrink-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
              {suggestion.label}
            </span>
            <span className="min-w-0 flex-1 truncate text-ui-base text-[var(--color-foreground-subtlest)]">
              {suggestion.description}
            </span>
          </span>
        ),
        action: "suggestion",
        suggestion,
        subagentName: suggestion.value,
      });
    }
  }
  if (mode === "mention") {
    for (const skill of skillItems) {
      list.push({
        id: skill.id,
        label: skill.name,
        description: skill.description,
        content: (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 font-medium text-[var(--color-foreground)]">
              {"$" + skill.name}
            </span>
            <span className="min-w-0 flex-1 truncate text-ui-base text-[var(--color-foreground-subtlest)]">
              {skill.description}
            </span>
          </span>
        ),
        action: "suggestion",
        skill,
      });
    }
  }
  return list;
}

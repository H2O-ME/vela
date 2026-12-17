import { Bot, Paperclip, WandSparkles } from "lucide-react";
import { commandMentionIcon } from "../lib/mentionChip.js";
import { isAppSlashCommandSuggestion } from "../lib/composerSlashCommands.js";
import { cn } from "../lib/cn.js";
import { FileDisplayInline } from "../lib/fileDisplay.js";
import {
  filterPromptInputSuggestions,
  type PromptInputSuggestionItem,
} from "../lib/promptInputTriggers.js";
import type { SkillMentionItem } from "../lib/skillsMentionProvider.js";
import {
  type PluginMentionItem,
  filterPluginMentionItems,
} from "../lib/pluginsMentionProvider.js";
import { PluginStoreAvatar } from "./sidebar/PluginStoreCard.js";
import type { ComposerAssistMode, PanelOption } from "./composerAssistSections.js";

/**
 * 面板行构建（从 ComposerAssist.tsx 拆出 —— 单文件超出架构 600 行上限）。
 * 键盘序号与展示顺序同源：附件 → 主候选 → slash 技能/子智能体 → mention 技能。
 *
 * 命令行用 value 显示短命令，保留 inputHint 供悬停查看完整用法。
 */
function SlashRowContent({ suggestion, group }: {
  suggestion: PromptInputSuggestionItem;
  group: NonNullable<PanelOption["group"]>;
}) {
  const app = isAppSlashCommandSuggestion(suggestion);
  const Icon = group === "commands" ? commandMentionIcon(suggestion.value) : group === "skills" ? WandSparkles : Bot;
  const label = group === "commands" && !app ? `/${suggestion.value}` : suggestion.label;
  return (
    <span
      title={[app ? `/${suggestion.value}` : suggestion.label, suggestion.description].filter(Boolean).join("\n")}
      className="grid min-w-0 flex-1 grid-cols-[1rem_minmax(0,min(36%,11rem))_minmax(0,1fr)] items-center gap-2.5"
    >
      <Icon className="size-4 text-foreground-subtle" strokeWidth={1.75} aria-hidden />
      <span className={cn("truncate text-ui-base font-medium text-foreground", !app && "font-mono")}>
        {label}
      </span>
      <span className="truncate text-ui-caption text-foreground-subtle">{suggestion.description}</span>
    </span>
  );
}

export function buildPanelOptions(input: {
  mode: ComposerAssistMode | null;
  attachmentAction?: { label: string };
  visibleSuggestions: PromptInputSuggestionItem[];
  filteredSkillSuggestions: PromptInputSuggestionItem[];
  filteredSubagentSuggestions: PromptInputSuggestionItem[];
  query: string;
  skillItems: SkillMentionItem[];
  pluginItems: PluginMentionItem[];
}): PanelOption[] {
  const {
    mode,
    attachmentAction,
    visibleSuggestions,
    filteredSkillSuggestions,
    filteredSubagentSuggestions,
    query,
    skillItems,
    pluginItems,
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
          <SlashRowContent suggestion={suggestion} group="commands" />
        ) : mode === "mention" ? (
          <span title={suggestion.value} className="min-w-0 flex-1">
            <FileDisplayInline
              path={suggestion.value}
              options={{
                showFilePath: true,
                iconSize: 16,
                className: "flex min-w-0 items-center gap-2.5",
                fileNameClassName: "max-w-[65%] shrink-0 truncate text-ui-base font-medium text-foreground last:max-w-none last:shrink",
                filePathClassName: "ml-auto truncate font-mono text-ui-caption text-foreground-subtle",
              }}
            />
          </span>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="min-w-0 flex-1 truncate">
              <FileDisplayInline path={suggestion.value} options={{ showFilePath: true, iconSize: 16 }} />
            </span>
          </span>
        ),
      action: "suggestion",
      suggestion,
    });
  }
  if (mode === "slash") {
    const skillsByName = new Map(skillItems.map((item) => [item.name, item] as const));
    for (const suggestion of filterPromptInputSuggestions(
      filteredSkillSuggestions,
      query,
    )) {
      const skillItem = skillsByName.get(suggestion.value);
      list.push({
        id: suggestion.id,
        label: suggestion.label,
        description: suggestion.description,
        group: "skills",
        content: <SlashRowContent suggestion={suggestion} group="skills" />,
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
        content: <SlashRowContent suggestion={suggestion} group="subagents" />,
        action: "suggestion",
        suggestion,
        subagentName: suggestion.value,
      });
    }
  }
  if (mode === "mention") {
    // 插件分组（照 ZCode PluginMentionOptionContent）：图标 + 本地化名称 +
    // 弱描述；冲突项保留可见但禁选，描述位换成冲突原因。
    for (const plugin of filterPluginMentionItems(pluginItems, query)) {
      list.push({
        id: plugin.id,
        label: plugin.name,
        description: plugin.description,
        content: (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <PluginStoreAvatar
              item={{
                name: plugin.name,
                listing: plugin.icon ? { icon: plugin.icon } : undefined,
              }}
              className="size-5 rounded-md"
              iconClassName="size-3"
            />
            <span className="max-w-[50%] shrink-0 truncate text-ui-base font-medium text-foreground">
              {plugin.displayLabel}
            </span>
            <span className="min-w-0 truncate text-ui-caption text-foreground-subtle">
              {plugin.disabled && plugin.disabledReason
                ? plugin.disabledReason
                : plugin.description}
            </span>
          </span>
        ),
        action: "suggestion",
        plugin,
      });
    }
    for (const skill of skillItems) {
      list.push({
        id: skill.id,
        label: skill.name,
        description: skill.description,
        content: (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <WandSparkles className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
            <span className="max-w-[50%] shrink-0 truncate text-ui-base font-medium text-foreground">
              {skill.name}
            </span>
            <span className="min-w-0 truncate text-ui-caption text-foreground-subtle">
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

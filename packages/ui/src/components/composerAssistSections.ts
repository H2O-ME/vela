import type { ReactNode } from "react";
import type { PromptInputSuggestionItem } from "../lib/promptInputTriggers.js";
import type { SkillMentionItem } from "../lib/skillsMentionProvider.js";
import type { PluginMentionItem } from "../lib/pluginsMentionProvider.js";
import type { ComposerSuggestionOption, ComposerSuggestionSection } from "./ComposerSuggestionPanel.js";
import { t } from "../i18n/messages.js";

/**
 * ComposerAssist 面板分区组装（从 ComposerAssist.tsx 拆出 —— 单文件超出
 * 架构 600 行上限；交互逻辑仍留在 hook 里，这里只做纯投影）。
 *
 * 三种模式共用同一套 PanelOption 池，键盘序号与展示顺序严格同源：
 * - slash：commands（catalog+App）→ skills → subagents 三组；
 * - action：附件动作 + 文件；
 * - mention：文件 → 插件 → 技能，保留各自的加载与错误状态。
 */

export type ComposerAssistMode = "action" | "mention" | "slash";

export interface PanelOption {
  id: string;
  label: string;
  description: string;
  /** 自定义整行内容（文件候选走 `FileDisplayInline`，ZCode 同款）。 */
  content?: ReactNode;
  action: "attach" | "suggestion";
  suggestion?: PromptInputSuggestionItem;
  /** 技能候选（mention 面板技能分组）：选中插入 `$name`，不走文件路径。 */
  skill?: SkillMentionItem;
  /** Slash 面板分组：commands/skills/subagents 三组顺序与键盘序号池一致。 */
  group?: "commands" | "skills" | "subagents";
  /** 子代理候选：选中插入 `@name` plain token（模型侧按类型名解析）。 */
  subagentName?: string;
  /** 插件候选（mention 面板插件分组）：选中插入 `@name`，冲突禁选。 */
  plugin?: PluginMentionItem;
}

export function toSectionOption(option: PanelOption): ComposerSuggestionOption {
  return {
    id: option.id,
    label: option.label,
    description: option.description,
    content: option.content,
    ...(option.plugin?.disabled ? { disabled: true } : {}),
    ...(option.plugin?.disabledReason
      ? { disabledReason: option.plugin.disabledReason }
      : {}),
  };
}

export function buildAssistSections(input: {
  mode: ComposerAssistMode;
  panelOptions: PanelOption[];
  hasAttachmentAction: boolean;
  catalogEmpty: boolean;
  fileSearch: { loading: boolean; error: string | null };
  skillSearch: { loading: boolean; error: string | null };
  pluginSearch: { loading: boolean; error: string | null };
}): ComposerSuggestionSection[] {
  const { mode, panelOptions } = input;
  const byGroup = (group: PanelOption["group"]) =>
    panelOptions.filter((option) => option.group === group).map(toSectionOption);
  const suggestionOptions = panelOptions
    .filter(
      (option) =>
        option.action === "suggestion" &&
        !option.skill &&
        !option.subagentName &&
        !option.plugin,
    )
    .map(toSectionOption);
  const skillOptions = panelOptions
    .filter((option) => option.skill)
    .map(toSectionOption);
  const pluginOptions = panelOptions
    .filter((option) => option.plugin)
    .map(toSectionOption);
  const attachOptions =
    mode === "action" && input.hasAttachmentAction
      ? panelOptions.filter((option) => option.action === "attach").map(toSectionOption)
      : [];

  if (mode === "slash") {
    return [
      {
        id: "commands",
        title: t("chat.slash.commands.title"),
        options: byGroup("commands"),
        emptyText: input.catalogEmpty
          ? t("chat.slash.emptyUnavailable")
          : t("chat.slash.emptyResults"),
      },
      {
        id: "skills",
        title: t("chat.slash.skills.title"),
        options: byGroup("skills"),
        loading: input.skillSearch.loading,
        errorText: input.skillSearch.error ?? undefined,
        emptyText: t("chat.slash.skills.empty"),
      },
      {
        id: "subagents",
        title: t("chat.slash.subagents.title"),
        options: byGroup("subagents"),
        emptyText: t("chat.slash.subagents.empty"),
      },
    ];
  }

  if (mode === "action") {
    return [
      ...(attachOptions.length > 0
        ? [
            {
              id: "add",
              title: t("chat.composer.addSection"),
              options: attachOptions,
              showHeader: false,
            },
          ]
        : []),
      {
        id: "files",
        title: t("chat.mention.files.title"),
        options: suggestionOptions,
        loading: input.fileSearch.loading,
        errorText: input.fileSearch.error,
        emptyText: t("chat.mention.files.empty"),
        showHeader: false,
      },
    ].filter((section) => section.options.length > 0 || section.id === "files");
  }

  return [
    {
      id: "files",
      title: t("chat.mention.files.title"),
      options: suggestionOptions,
      loading: input.fileSearch.loading,
      errorText: input.fileSearch.error,
      emptyText: t("chat.mention.files.empty"),
      showHeader: false,
    },
    ...(pluginOptions.length > 0 || input.pluginSearch.loading || input.pluginSearch.error
      ? [
          {
            id: "plugins",
            title: t("chat.mention.plugins.title"),
            options: pluginOptions,
            loading: input.pluginSearch.loading,
            errorText: input.pluginSearch.error ?? undefined,
            emptyText: t("chat.mention.plugins.empty"),
            showHeader: true,
          },
        ]
      : []),
    ...(skillOptions.length > 0 || input.skillSearch.loading || input.skillSearch.error
      ? [
          {
            id: "skills",
            title: t("chat.mention.skills.title"),
            options: skillOptions,
            loading: input.skillSearch.loading,
            errorText: input.skillSearch.error ?? undefined,
            showHeader: true,
          },
        ]
      : []),
  ];
}

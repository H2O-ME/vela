import { useEffect, useMemo, useState } from "react";
import type {
  AgentSummary,
  WorkspaceSlashCommand,
  SkillSummary,
} from "@vela/shared";
import type { PromptInputSuggestionItem } from "./promptInputTriggers.js";
import {
  buildAppSlashCommandSuggestions,
  normalizeSlashCommandValue,
  type AppSlashCommand,
} from "./composerSlashCommands.js";
import { mapSkillsToMentionItems, type SkillMentionItem } from "./skillsMentionProvider.js";

/**
 * Slash 面板三组装配的纯函数与数据 hook（照 ZCode `SlashCommandPlugin.tsx`
 * 的 `commandSuggestions / skillSuggestions / subagentSuggestions` 三路）。
 *
 * 归属纪律（ZCode 同款，逐条照抄）：
 * - 命令目录以 Host 的 workspace presentation 为权威，前端不写死命令表；
 * - App 本地命令追加在 catalog 之后，同名时以 catalog 为准不遮蔽；
 * - `plan` 是 Composer 本地操作，catalog 里出现同名时在 UI 侧过滤掉
 *   （Vela 没有 plan 模式，catalog 本就不含 `plan`，此过滤是防御）。
 */

export interface SlashCatalogSuggestion extends PromptInputSuggestionItem {
  /** catalog 条目（命中命令组时有值；App 命令走 AppSlashCommand 分支）。 */
  catalogCommand?: WorkspaceSlashCommand;
}

/** catalog → 建议项（ZCode `buildSlashSuggestions` 同形）。 */
export function buildSlashSuggestions(
  commands: readonly WorkspaceSlashCommand[],
): PromptInputSuggestionItem[] {
  return commands.flatMap((command) => {
    const value = normalizeSlashCommandValue(command.name);
    if (!value || value.toLowerCase() === "plan") return [];
    return [
      {
        id: `slash:${value}`,
        trigger: "/" as const,
        value,
        label: command.inputHint?.trim() || `/${value}`,
        description: command.description,
        keywords: [
          ...new Set([value, command.name, command.description, command.inputHint ?? ""]),
        ],
      },
    ];
  });
}

/**
 * 拼接 catalog 与 App 命令：catalog 在前，App 追加且同名不遮蔽。
 * `excluded` 是调用方不想展示的命令名集合（归一后比较）。
 */
export function buildSlashCommandSuggestions(args: {
  catalog: readonly WorkspaceSlashCommand[];
  appCommands: readonly AppSlashCommand[];
  excluded?: readonly string[];
}): PromptInputSuggestionItem[] {
  const excluded = new Set(
    (args.excluded ?? []).map((name) => normalizeSlashCommandValue(name).toLowerCase()),
  );
  const cliSuggestions = buildSlashSuggestions(args.catalog).filter(
    (item) => !excluded.has(item.value.toLowerCase()),
  );
  const cliValues = new Set(cliSuggestions.map((item) => item.value.toLowerCase()));
  const appSuggestions = buildAppSlashCommandSuggestions(args.appCommands).filter(
    (item) =>
      !cliValues.has(item.value.toLowerCase()) &&
      !excluded.has(item.value.toLowerCase()),
  );
  return [...cliSuggestions, ...appSuggestions];
}

/** 子代理建议项（ZCode `buildSubagentSuggestions`：走 mention 映射后再投影）。 */
export function buildSubagentSuggestions(
  agents: readonly AgentSummary[],
): PromptInputSuggestionItem[] {
  return agents
    .filter((agent) => agent.enabled)
    .map((agent) => ({
      id: `subagent:${agent.id}`,
      trigger: "/" as const,
      value: agent.name,
      label: agent.name,
      description: agent.description,
      keywords: [...new Set([agent.name, agent.description, "subagent", "agent"])],
    }));
}

/** 技能建议项（ZCode `buildSkillSuggestions`：`$name` 标签 + skill 关键词）。 */
export function buildSkillSlashSuggestions(
  skills: readonly SkillSummary[],
): PromptInputSuggestionItem[] {
  return mapSkillsToMentionItems(skills).map((item) => ({
    id: `skill-slash:${item.id}`,
    trigger: "/" as const,
    value: item.name,
    label: `$${item.name}`,
    description: item.description,
    keywords: [...new Set(["skill", "skills", item.name, item.description])],
  }));
}

export type { SkillMentionItem };

/**
 * 拉 workspace 命令目录（`readPresentation`）。
 * 面板关闭时不发请求；项目切换时丢弃旧结果。
 * 服务经参数注入：`lib/` 不直接依赖 `store`（架构方向约束）。
 */
export function useWorkspaceSlashCatalog(args: {
  projectId: string | null;
  enabled: boolean;
  projectService: {
    readPresentation(input: {
      projectId: string;
    }): Promise<{ slashCommands: WorkspaceSlashCommand[] }>;
  };
}): { commands: WorkspaceSlashCommand[]; loading: boolean; error: string | null } {
  const { projectId, enabled, projectService } = args;
  const [commands, setCommands] = useState<WorkspaceSlashCommand[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !projectId) {
      setCommands([]);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void projectService
      .readPresentation({ projectId })
      .then((result) => {
        if (cancelled) return;
        setCommands(result.slashCommands);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, projectId, projectService]);

  return useMemo(
    () => ({ commands, loading, error }),
    [commands, error, loading],
  );
}

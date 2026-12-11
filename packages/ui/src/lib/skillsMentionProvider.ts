import { useEffect, useMemo, useState } from "react";
import type { SkillSummary } from "@vela/shared";

/**
 * 技能提及 provider（移植 ZCode `mentions/providers/skillsMentionProvider.ts`）。
 *
 * 与 ZCode 的结构差异（据实裁剪）：
 * - ZCode 有 plugin scope 与 provider 过滤（多工具面）；Vela 只有
 *   workspace/user 两 scope 且单一 Agent 面，同名折叠只保留两级优先级；
 * - `$` 面板是执行入口不是来源管理页：同名技能按名折叠
 *   （workspace 优先于 user），设置页仍展示完整来源；
 * - 插入形态：`$name` 纯文本（后端 `buildPromptContext` 已按此激活），
 *   不写 markdown 链接（Vela 是 textarea、无 Lexical 节点层；
 *   ZCode 的 `[ $name ](path)` 链接形态依赖其消息渲染解析，本仓没有）。
 */

export interface SkillMentionItem {
  id: string;
  name: string;
  description: string;
  scope: SkillSummary["scope"];
  path: string;
}

/** 同名折叠（优先 workspace，其次 user），描述带来源前缀。 */
export function mapSkillsToMentionItems(
  skills: readonly SkillSummary[],
): SkillMentionItem[] {
  const scopePriority: Record<SkillSummary["scope"], number> = {
    workspace: 0,
    user: 1,
    plugin: 2,
  };
  const byName = new Map<string, SkillSummary>();
  for (const skill of skills) {
    if (!skill.enabled) continue;
    const key = skill.name.trim().toLowerCase();
    const current = byName.get(key);
    if (!current || scopePriority[skill.scope] < scopePriority[current.scope]) {
      byName.set(key, skill);
    }
  }
  return [...byName.values()].map((skill) => ({
    id: `skill:${skill.id}`,
    name: skill.name,
    description: skill.description,
    scope: skill.scope,
    path: skill.path,
  }));
}

/** 本地 includes 过滤（与 ZCode `filterMentionItemsWithOptions` 的 requireQuery 语义一致）。 */
export function filterSkillMentionItems(
  items: readonly SkillMentionItem[],
  query: string,
): SkillMentionItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q),
  );
}

export interface SkillsMentionResult {
  items: SkillMentionItem[];
  loading: boolean;
  error: string | null;
}

/**
 * 拉当前 workspace 的技能清单并映射为提及项。
 * 面板关闭（`enabled=false`）时不发请求、不保留旧结果。
 *
 * 服务经参数注入（由组件层传入 `useVelaServices().skillsService`）：
 * `lib/` 是纯逻辑层，不直接依赖 `store`（架构方向约束，
 * 与 `useComposerAttachments` 的注入方式一致）。
 */
export function useSkillsMentionProvider(args: {
  workspacePath: string | null;
  query: string;
  enabled: boolean;
  skillsService: {
    list(input: {
      workspacePath: string;
    }): Promise<{ skills: SkillSummary[] }>;
  };
}): SkillsMentionResult {
  const { skillsService } = args;
  const [allItems, setAllItems] = useState<SkillMentionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { workspacePath, enabled } = args;

  useEffect(() => {
    if (!enabled || !workspacePath) {
      setAllItems([]);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void skillsService
      .list({ workspacePath })
      .then((result) => {
        if (cancelled) return;
        setAllItems(mapSkillsToMentionItems(result.skills));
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
  }, [enabled, skillsService, workspacePath]);

  const items = useMemo(
    () => filterSkillMentionItems(allItems, args.query),
    [allItems, args.query],
  );

  return { items, loading, error };
}

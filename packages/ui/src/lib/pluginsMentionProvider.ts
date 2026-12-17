import { useEffect, useMemo, useState } from "react";
import type { PluginReferenceCatalogEntry } from "@vela/shared";

/**
 * 插件提及 provider（移植 ZCode `mentions/providers/pluginsMentionProvider.ts`
 * 的映射口径，数据走 Host 的 `getReferenceCatalog` 只读投影）。
 *
 * - 只展示 enabled 条目（disabled 不进候选；引用目录本身只含启用项）；
 * - 同名冲突（conflictingPluginIds 非空）保持可见但 disabled，
 *   行内展示冲突原因（V1 fail closed，与 ZCode 一致）；
 * - 展示名按当前 locale 走全应用统一解析：`displayNameI18n[zh-CN]`
 *   → `displayName` → slug 格式化；搜索面并入全部语言显示名，
 *   英文界面下打中文名也能命中（Vela 当前只有中文界面，口径同）。
 *
 * Vela 与 ZCode 的差异（据实裁剪）：
 * - 无 session-owned authority 区分（单窗口单 Host），目录按 workspace
 *   直接读取；无商店推荐位排序（order），目录序即展示序；
 * - 节点保存 `@name` 原文。`[@name](plugin://id)` 载体依赖运行时 reminder 解析，
 *   本仓运行时未接，见偏离清单 #25。
 */

export interface PluginMentionItem {
  id: string;
  pluginId: string;
  name: string;
  /** 当前 locale 的展示名（中文目录优先）。 */
  displayLabel: string;
  description: string;
  icon?: string;
  disabled: boolean;
  disabledReason?: string;
  keywords: string[];
}

/** 本地化文本解析（照 ZCode shared `resolveLocalizedText`，locale 写死 zh-CN）。 */
export function resolveLocalizedText(
  base: string | undefined,
  i18n: Record<string, string> | undefined,
): string | undefined {
  if (i18n) {
    const exact = i18n["zh-CN"];
    if (exact) return exact;
    const match = Object.entries(i18n).find(([key]) => key.split("-")[0] === "zh");
    if (match?.[1]) return match[1];
  }
  return base;
}

const NAME_ACRONYMS: Record<string, string> = {
  mcp: "MCP",
  api: "API",
  ui: "UI",
  ai: "AI",
  pdf: "PDF",
  sql: "SQL",
  git: "Git",
};

/** slug → 可读标题（照 ZCode `formatCanonicalPluginName` 子集）。 */
export function formatCanonicalPluginName(name: string): string {
  return name
    .trim()
    .split(/[-_]+/u)
    .filter(Boolean)
    .map(
      (part) =>
        NAME_ACRONYMS[part.toLowerCase()] ??
        `${part.charAt(0).toLocaleUpperCase("zh-CN")}${part.slice(1)}`,
    )
    .join(" ");
}

/** 展示名解析（照 ZCode `resolvePluginDisplayName`）。 */
export function resolvePluginDisplayName(
  entry: Pick<PluginReferenceCatalogEntry, "name" | "displayName" | "displayNameI18n">,
): string {
  return (
    resolveLocalizedText(entry.displayName, entry.displayNameI18n) ??
    formatCanonicalPluginName(entry.name)
  );
}

export function mapPluginCatalogToMentionItems(
  entries: readonly PluginReferenceCatalogEntry[],
  labels: { conflictReason: string },
): PluginMentionItem[] {
  return entries
    .filter((entry) => entry.enabled)
    .map((entry) => {
      const conflicted = entry.conflictingPluginIds.length > 0;
      return {
        id: `plugin:${entry.pluginId}`,
        pluginId: entry.pluginId,
        name: entry.name,
        displayLabel: resolvePluginDisplayName(entry),
        description:
          resolveLocalizedText(entry.description, entry.descriptionI18n) ?? "",
        ...(entry.icon ? { icon: entry.icon } : {}),
        disabled: conflicted,
        ...(conflicted ? { disabledReason: labels.conflictReason } : {}),
        keywords: [
          entry.name,
          entry.pluginId,
          entry.marketplace,
          ...(entry.displayName ? [entry.displayName] : []),
          ...Object.values(entry.displayNameI18n ?? {}),
          ...Object.values(entry.descriptionI18n ?? {}),
        ],
      };
    });
}

export function filterPluginMentionItems(
  items: readonly PluginMentionItem[],
  query: string,
): PluginMentionItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter((item) =>
    [item.name, item.pluginId, item.displayLabel, item.description, ...item.keywords]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
}

export interface PluginsMentionResult {
  items: PluginMentionItem[];
  loading: boolean;
  error: string | null;
}

/**
 * @ 面板打开时拉插件引用目录（服务经参数注入，lib 层不直连 store，
 * 与 useSkillsMentionProvider 同纪律）。面板关闭时不发请求、不保留旧结果。
 */
export function usePluginsMentionProvider(args: {
  workspacePath: string | null;
  query: string;
  enabled: boolean;
  conflictReason: string;
  pluginsService: {
    getReferenceCatalog(input: {
      workspacePath: string;
    }): Promise<{ plugins: PluginReferenceCatalogEntry[] }>;
  };
}): PluginsMentionResult {
  const { pluginsService, conflictReason } = args;
  const [allItems, setAllItems] = useState<PluginMentionItem[]>([]);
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
    void pluginsService
      .getReferenceCatalog({ workspacePath })
      .then((result) => {
        if (cancelled) return;
        setAllItems(
          mapPluginCatalogToMentionItems(result.plugins, { conflictReason }),
        );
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
  }, [conflictReason, enabled, pluginsService, workspacePath]);

  const items = useMemo(
    () => filterPluginMentionItems(allItems, args.query),
    [allItems, args.query],
  );

  return { items, loading, error };
}

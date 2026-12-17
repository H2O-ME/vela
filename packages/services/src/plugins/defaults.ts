import type { KnownMarketplaceRecord } from "./store.js";

/**
 * 默认市场播种（移植 ZCode `packages/shared/src/plugin-marketplaces.ts`
 * 的 `DEFAULT_PLUGIN_MARKETPLACES` + `ensureDefaultPluginMarketplaces`）。
 *
 * 三项默认：
 * - `zcode-plugins-official`：ZCode 官方市场（CDN manifest）。条目形状与
 *   ZCode 完全一致地登记进 known_marketplaces.json——Vela 是 ZCode 插件
 *   生态的兼容端，官方目录在两边应当指向同一个市场，而不是另起一个
 *   Vela 私有官方市场（那会把同一生态劈成两半）。
 * - `claude-plugins-official`：Claude Code 官方市场（GitHub 源
 *   `anthropics/claude-plugins-official`）。GitHub 不可达时其刷新失败
 *   按 ZCode 纪律在 UI 侧静默（该 id 的 refreshFailure 不弹错误条），
 *   这里只负责登记记录。
 * - `vela-plugins`：Vela 官方示例市场（GitHub 仓 `H2O-ME/vela-plugins`）。
 *   同为 ZCode 生态格式（`.claude-plugin/marketplace.json`），两边都可添加；
 *   Vela 额外播种登记，使用户开箱即可看到一条真实可装的插件链路。
 *
 * 播种纪律与 ZCode 一字不差：**只补缺失 id，永不覆盖已有记录**
 * （用户改过 source 或删掉记录后，重新登记只发生在 id 整体缺失时补一条）。
 */

/** 与 ZCode 同值的官方市场 id（协议投影与 UI 静默判断共用）。 */
export const ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "zcode-plugins-official";
export const CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "claude-plugins-official";
export const VELA_OFFICIAL_PLUGIN_MARKETPLACE_ID = "vela-plugins";

const OFFICIAL_MARKETPLACE_IDS = new Set([
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
]);

/** 是否官方市场 id（声明守卫与 overview 投影共用，见 ZCode `isOfficialMarketplaceId`）。 */
export function isOfficialMarketplaceId(id: string): boolean {
  return OFFICIAL_MARKETPLACE_IDS.has(id);
}

export interface DefaultPluginMarketplace {
  id: string;
  source: string;
  name: string;
  description: string;
  pluginCount: number;
  lastUpdated?: string;
}

export const DEFAULT_PLUGIN_MARKETPLACES: DefaultPluginMarketplace[] = [
  {
    id: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: "https://cdn-zcode.z.ai/zcode/official-plugin/marketplace.json",
    name: ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    description:
      "Official ZCode plugins marketplace: built-in and community plugins for ZCode.",
    pluginCount: 0,
  },
  {
    id: CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: "anthropics/claude-plugins-official",
    name: CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    description:
      "Directory of popular Claude Code extensions including development tools, productivity plugins, and MCP integrations",
    pluginCount: 0,
  },
  {
    id: VELA_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    source: "H2O-ME/vela-plugins",
    name: VELA_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    description:
      "Vela 官方插件市场示例：与 ZCode/Claude 插件生态同格式的 marketplace.json + plugin.json。",
    pluginCount: 1,
  },
];

/**
 * 用户输入串 → 规范 source 记录（移植 ZCode
 * `defaultMarketplaceSourceFromString` + `parseMarketplaceSourceInput`）：
 * - `https://github.com/owner/repo[.git][#ref]` → { source: "git", url: "...git", ref? }
 *   （公开仓优先走 zipball，但 source 记录保持 git——与 ZCode 落盘形状一致，
 *    两边读同一份 known_marketplaces.json 时不用猜对方的私有写法）；
 * - `owner/repo[#ref|@ref]` 简写 → { source: "github", repo, ref? }；
 * - 其余 https URL → { source: "url", url }（含 .json manifest 直链与 .git 仓）；
 * - `git@host:path` SSH 形态 → { source: "git", url, ref? }；
 * - 本地路径（./ ../ / ~/ X:\）→ { source: "directory"|"file", path }（存在性在调用方校验）。
 */
export type MarketplaceSourceInput =
  | { source: "url"; url: string }
  | { source: "github"; repo: string; ref?: string }
  | { source: "git"; url: string; ref?: string }
  | { source: "file"; path: string }
  | { source: "directory"; path: string };

function splitRef(input: string): { url: string; ref?: string } {
  const index = input.lastIndexOf("#");
  if (index < 0) return { url: input };
  return { url: input.slice(0, index), ref: input.slice(index + 1) };
}

function splitGitHubShorthand(input: string): { url: string; ref?: string } {
  const hash = input.lastIndexOf("#");
  const at = input.lastIndexOf("@");
  const index = Math.max(hash, at);
  if (index <= 0) return { url: input };
  return { url: input.slice(0, index), ref: input.slice(index + 1) };
}

function isGitSshUrl(input: string): boolean {
  return /^[a-zA-Z0-9._-]+@[^:]+:.+/.test(input);
}

/** 本地路径输入（相对/绝对/波浪）解析；非路径形态返回 null。`~` 用注入 home 展开，不读 process.env.HOME。 */
export function resolvePathInput(
  input: string,
  homeDirectory: string,
): string | null {
  if (
    input.startsWith("./") ||
    input.startsWith("../") ||
    input.startsWith("/") ||
    input.startsWith("~") ||
    /^[a-zA-Z]:[/\\]/.test(input)
  ) {
    return input.startsWith("~")
      ? joinHome(homeDirectory, input.slice(1))
      : resolvePath(input);
  }
  return null;
}

function joinHome(home: string, rest: string): string {
  const trimmed = rest.replace(/^[/\\]/, "");
  return trimmed ? `${home.replace(/[/\\]+$/, "")}/${trimmed}` : home;
}

function resolvePath(input: string): string {
  // 不引 node:path 的 resolve 语义差异：本地路径在调用方用 node 的 path.resolve 落地，
  // 这里只做形态判定（与 ZCode resolvePathInput 一段的内容一致）。
  return input;
}

/**
 * 解析用户在「添加市场」里输入的一行。
 *
 * 与 ZCode `parseMarketplaceSourceInput` 同路由；存在性校验由调用方完成
 * （本地路径要 stat，远程形态不校验可达性——刷新时才知道）。
 */
export function parseMarketplaceSourceInput(
  input: string,
  homeDirectory = "",
): MarketplaceSourceInput {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new Error("Marketplace source is empty");
  }

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    const { url, ref } = splitRef(trimmed);
    if (url.endsWith(".git") || url.includes("/_git/")) {
      return ref ? { source: "git", url, ref } : { source: "git", url };
    }
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      parsed = null;
    }
    if (
      parsed &&
      (parsed.hostname === "github.com" || parsed.hostname === "www.github.com")
    ) {
      const match = parsed.pathname.match(/^\/([^/]+\/[^/]+?)(?:\/|\.git|$)/);
      if (match?.[1]) {
        const gitUrl = url.endsWith(".git") ? url : `${url}.git`;
        return ref ? { source: "git", url: gitUrl, ref } : { source: "git", url: gitUrl };
      }
    }
    return { source: "url", url };
  }

  if (isGitSshUrl(trimmed)) {
    const { url, ref } = splitRef(trimmed);
    return ref ? { source: "git", url, ref } : { source: "git", url };
  }

  const localPath = resolvePathInput(trimmed, homeDirectory);
  if (localPath !== null) {
    // 存在性与 file/directory 二分在调用方 stat 后完成，这里先给 directory 形态占位，
    // 调用方必须复核（见 service.addMarketplace）。
    return { source: "directory", path: localPath };
  }

  if (trimmed.includes("/") && !trimmed.includes(":")) {
    const { url: repo, ref } = splitGitHubShorthand(trimmed);
    return ref ? { source: "github", repo, ref } : { source: "github", repo };
  }

  throw new Error(`Unsupported marketplace source: ${input}`);
}

/** 播种用的默认记录形状（与 ZCode `defaultMarketplaceSourceFromString` 同输出）。 */
export function defaultMarketplaceRecord(
  marketplace: DefaultPluginMarketplace,
  now: string,
): KnownMarketplaceRecord {
  return {
    id: marketplace.id,
    source: sourceRecordFromInput(
      parseMarketplaceSourceInput(marketplace.source),
    ),
    name: marketplace.name,
    description: marketplace.description,
    addedAt: now,
    ...(marketplace.lastUpdated ? { lastUpdated: marketplace.lastUpdated } : {}),
    pluginCount: marketplace.pluginCount,
  };
}

export function sourceRecordFromInput(
  source: MarketplaceSourceInput,
): KnownMarketplaceRecord["source"] {
  switch (source.source) {
    case "url":
      return { source: "url", url: source.url };
    case "github":
      return {
        source: "github",
        repo: source.repo,
        ...(source.ref ? { ref: source.ref } : {}),
      };
    case "git":
      return {
        source: "git",
        url: source.url,
        ...(source.ref ? { ref: source.ref } : {}),
      };
    case "file":
      return { source: "file", path: source.path };
    case "directory":
      return { source: "directory", path: source.path };
  }
}

/** 缺失的默认市场记录（只补 id 缺失者，绝不覆盖已有记录）。 */
export function missingDefaultMarketplaces(
  known: readonly KnownMarketplaceRecord[],
  now: string,
): KnownMarketplaceRecord[] {
  const existingIds = new Set(known.map((record) => record.id));
  return DEFAULT_PLUGIN_MARKETPLACES.filter(
    (marketplace) => !existingIds.has(marketplace.id),
  ).map((marketplace) => defaultMarketplaceRecord(marketplace, now));
}

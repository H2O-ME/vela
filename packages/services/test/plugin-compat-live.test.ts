import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPluginsService } from "../src/plugins/service.js";
import { readPluginManifestFromRoot } from "../src/plugins/manifest.js";
import { enumeratePluginComponents } from "../src/plugins/components.js";
import { createSkillsService } from "../src/skills/service.js";
import { loadCustomCommand } from "../src/custom-commands.js";

/**
 * 真实兼容性实测（默认跳过网联的部分需显式开启）：
 * 走 ZCode 官方 CDN 目录的真实插件，验证 Vela 的拉取/解压/枚举/投影链路。
 *
 * 运行方式（需要网络）：
 *   VELA_LIVE_PLUGIN_TEST=1 pnpm --filter @vela/services exec tsx --test test/plugin-compat-live.test.ts
 *
 * 覆盖：
 * - mimosa（url zip 源，带 hooks/mcp/commands/skills，真实官方插件）：
 *   安装成功、plugin.json 可读、组件枚举含 command+skill、
 *   启用投影含 skillRoots/commandRoots；
 * - github（url zip 源）：安装成功、投影可用；
 * - 引用目录（getReferenceCatalog）：已装插件在目录中、本地化字段在。
 */
const LIVE = process.env["VELA_LIVE_PLUGIN_TEST"] === "1";

const OFFICIAL_MARKETPLACE = "zcode-plugins-official";

export async function installLivePlugin(
  service: ReturnType<typeof createPluginsService>,
  pluginName: string,
): Promise<{
  record: {
    id: string;
    version: string;
    installPath?: string;
    componentTypes?: string[];
    components?: Array<{ kind: string; items: Array<{ name: string }> }>;
  };
  manifestName: string | null;
  counts: Record<string, number>;
}> {
  const result = await service.installPlugin({
    workspacePath: process.cwd(),
    pluginName,
    marketplace: OFFICIAL_MARKETPLACE,
  });
  const record = result.overview.installedPlugins.find(
    (p) => p.id === `${pluginName}@${OFFICIAL_MARKETPLACE}`,
  );
  assert.ok(record, `${pluginName} 应出现在 installedPlugins`);
  const root = record.installPath ?? "";
  assert.ok(existsSync(root), `${pluginName} 安装目录应存在: ${root}`);
  const loaded = await readPluginManifestFromRoot(root);
  const groups = await enumeratePluginComponents(root, loaded?.manifest ?? null);
  const counts: Record<string, number> = {};
  for (const group of groups) counts[group.kind] = group.items.length;
  return {
    record: {
      id: record.id,
      version: record.version ?? "",
      installPath: record.installPath,
      componentTypes: record.componentTypes,
      components: record.components,
    },
    manifestName: loaded?.manifest?.name ?? null,
    counts,
  };
}

test("live: mimosa 安装 + 枚举 + 投影", { skip: !LIVE }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-live-mimosa-"));
  const pluginsDir = join(dir, "plugins");
  const service = createPluginsService({
    pluginsDir,
    cliConfigFile: join(pluginsDir, "config.json"),
    homeDirectory: dir,
  });
  try {
    // 进页自动刷新是 fire-and-forget；先显式刷新官方市场拿到真实目录。
    await service.updateMarketplace({
      workspacePath: dir,
      marketplace: OFFICIAL_MARKETPLACE,
    });
    const before = await service.getOverview({ workspacePath: dir });
    assert.ok(
      before.availablePlugins.some((p) => p.id === `mimosa@${OFFICIAL_MARKETPLACE}`),
      "官方目录应含 mimosa 条目",
    );

    const { record, manifestName, counts } = await installLivePlugin(service, "mimosa");
    assert.equal(manifestName, "mimosa");
    assert.ok((counts["skill"] ?? 0) >= 1, `mimosa 应有 skill 组件，实测 ${JSON.stringify(counts)}`);
    assert.ok((counts["command"] ?? 0) >= 1, `mimosa 应有 command 组件，实测 ${JSON.stringify(counts)}`);

    const projections = await service.listEnabledPluginProjections();
    const projection = projections.find((p) => p.pluginId === record.id);
    assert.ok(projection, "mimosa 应在启用投影中");
    assert.ok(projection.skillRoots.length >= 1, "应有 skillRoots");
    assert.ok(projection.commandRoots.length >= 1, "应有 commandRoots");

    const catalog = await service.getReferenceCatalog({ workspacePath: dir });
    const entry = catalog.plugins.find((p) => p.pluginId === record.id);
    assert.ok(entry, "引用目录应含 mimosa");
    assert.equal(entry.enabled, true);
    assert.ok(entry.displayNameI18n?.["zh-CN"], "引用目录应带中文名");
    assert.ok(entry.skillQualifiedNames.length >= 1, "应有 skillQualifiedNames");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("live: mimosa 技能经发现链路可见 + 命令可展开", { skip: !LIVE }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-live-runtime-"));
  const pluginsDir = join(dir, "plugins");
  const service = createPluginsService({
    pluginsDir,
    cliConfigFile: join(pluginsDir, "config.json"),
    homeDirectory: dir,
  });
  try {
    await service.updateMarketplace({
      workspacePath: dir,
      marketplace: OFFICIAL_MARKETPLACE,
    });
    const { counts } = await installLivePlugin(service, "mimosa");

    // 技能发现链路（与 Host 装配点同路径）：extraSkillRoots 喂插件根，
    // list 应出现 scope=plugin 的 mimosa 技能。
    const skills = createSkillsService({
      homeDirectory: dir,
      stateFilePath: join(dir, "skills-state.json"),
      extraSkillRoots: async () => {
        const projections = await service.listEnabledPluginProjections();
        return projections.flatMap((projection) => projection.skillRoots);
      },
    });
    const listed = await skills.service.list({ workspacePath: dir });
    const pluginSkills = listed.skills.filter((skill) => skill.scope === "plugin");
    assert.ok(
      pluginSkills.length >= 1,
      `插件技能应经发现链路可见，实测 ${JSON.stringify(pluginSkills.map((s) => s.name))}`,
    );
    assert.ok(
      pluginSkills.every((skill) => skill.enabled),
      "插件技能应默认启用",
    );

    // 命令运行时链路（与 session-runtime 同路径）：loadCustomCommand
    // 应从插件命令根找到至少一条命令并可展开。
    const commandRoots = await service.listEnabledPluginCommandRoots();
    assert.ok(commandRoots.length >= 1, "应有插件命令根");
    const commands = counts["command"] ?? 0;
    assert.ok(commands >= 1, "mimosa 应有命令组件");
    // 取枚举到的第一条命令名验证可加载（不硬编码具体名，随目录版本走）。
    const projections = await service.listEnabledPluginProjections();
    const root = projections[0]?.rootPath ?? "";
    const loadedManifest = await readPluginManifestFromRoot(root);
    const groups = await enumeratePluginComponents(root, loadedManifest?.manifest ?? null);
    const commandName = groups
      .find((group) => group.kind === "command")
      ?.items[0]?.name;
    assert.ok(commandName, "应枚举到至少一条命令名");
    const loaded = await loadCustomCommand({
      workingDirectory: dir,
      homeDirectory: dir,
      extraCommandRoots: commandRoots,
      name: commandName,
    });
    assert.ok(loaded.content.length > 0, "命令正文应可读");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("live: github 插件安装 + 投影", { skip: !LIVE }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-live-github-"));
  const pluginsDir = join(dir, "plugins");
  const service = createPluginsService({
    pluginsDir,
    cliConfigFile: join(pluginsDir, "config.json"),
    homeDirectory: dir,
  });
  try {
    await service.updateMarketplace({
      workspacePath: dir,
      marketplace: OFFICIAL_MARKETPLACE,
    });
    const { record, manifestName } = await installLivePlugin(service, "github");
    assert.equal(manifestName, "github");
    const projections = await service.listEnabledPluginProjections();
    assert.ok(
      projections.some((p) => p.pluginId === record.id),
      "github 应在启用投影中",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

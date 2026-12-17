import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPluginsService } from "../src/plugins/service.js";
import { parseMarketplaceManifest, parseManifestText } from "../src/plugins/manifest.js";
import { parseMarketplaceSourceInput } from "../src/plugins/defaults.js";

/**
 * 插件市场离线测试：用本地目录 fixture 做市场源，全程不发网络请求。
 * 覆盖：manifest 宽松归一、source 路由、官方 id 防冒用、安装/启停/卸载、
 * 技能与命令投影、刷新失败保留快照。
 */

function writeMarketplaceFixture(root: string): string {
  const pluginDir = join(root, "plugins", "demo");
  mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(pluginDir, "skills", "greet"), { recursive: true });
  mkdirSync(join(pluginDir, "commands"), { recursive: true });
  writeFileSync(
    join(pluginDir, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", version: "1.2.3", description: "演示插件" }),
  );
  writeFileSync(
    join(pluginDir, "skills", "greet", "SKILL.md"),
    "---\nname: greet\ndescription: 打招呼\n---\n\n打个招呼。\n",
  );
  writeFileSync(
    join(pluginDir, "commands", "wave.md"),
    "---\ndescription: 挥手\n---\n\n挥手。$ARGUMENTS\n",
  );
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "demo-market",
      description: "演示市场",
      plugins: [
        {
          name: "demo",
          description: "演示插件",
          version: "1.2.3",
          source: "./plugins/demo",
        },
      ],
    }),
  );
  return root;
}

function failingFetch(): typeof fetch {
  return (async () => {
    throw new Error("offline");
  }) as typeof fetch;
}

test("parseMarketplaceManifest：宽松归一（坏条目跳过、字典形状、依赖归一）", () => {
  const manifest = parseMarketplaceManifest({
    name: "demo-market",
    plugins: {
      alpha: { source: "./plugins/alpha", dependencies: ["beta", "gamma@other", { name: "delta", marketplace: "m2" }] },
      beta: { source: { source: "github", repo: "o/r" } },
      "": { source: "./x" },
    },
  });
  assert.equal(manifest?.name, "demo-market");
  assert.equal(manifest?.plugins.length, 2);
  assert.deepEqual(manifest?.plugins[0]?.dependencies, ["beta", "gamma@other", "delta@m2"]);
});

test("parseMarketplaceManifest：市场名不合规返回 null", () => {
  assert.equal(parseMarketplaceManifest({ name: "Bad Name!", plugins: [] }), null);
  assert.equal(parseMarketplaceManifest({ plugins: [] }), null);
  assert.throws(() => parseManifestText("{not json"));
});

test("parseMarketplaceSourceInput：GitHub 简写与 HTTPS 路由", () => {
  assert.deepEqual(parseMarketplaceSourceInput("owner/repo"), {
    source: "github",
    repo: "owner/repo",
  });
  assert.deepEqual(parseMarketplaceSourceInput("owner/repo#v1"), {
    source: "github",
    repo: "owner/repo",
    ref: "v1",
  });
  assert.deepEqual(parseMarketplaceSourceInput("https://github.com/owner/repo"), {
    source: "git",
    url: "https://github.com/owner/repo.git",
  });
  assert.deepEqual(parseMarketplaceSourceInput("https://example.com/m.json"), {
    source: "url",
    url: "https://example.com/m.json",
  });
});

test("插件市场：本地市场添加 → 安装 → 投影 → 启停 → 卸载", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugins-test-"));
  const pluginsDir = join(dir, "userData", "plugins");
  const marketRoot = writeMarketplaceFixture(join(dir, "market"));
  const service = createPluginsService({
    pluginsDir,
    cliConfigFile: join(pluginsDir, "config.json"),
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  const workspacePath = join(dir, "ws");
  mkdirSync(workspacePath, { recursive: true });

  try {
    const added = await service.addMarketplace({ workspacePath, source: marketRoot });
    assert.equal(added.overview.capability.supported, true);
    assert.ok(
      added.overview.marketplaces.some((m) => m.id === "demo-market"),
      "市场应登记进 overview",
    );
    assert.ok(
      added.overview.availablePlugins.some((p) => p.id === "demo@demo-market"),
      "条目应可浏览",
    );
    // 默认市场播种在列（只补缺失）。
    assert.ok(added.overview.marketplaces.some((m) => m.id === "vela-plugins"));

    const installed = await service.installPlugin({
      workspacePath,
      pluginName: "demo",
      marketplace: "demo-market",
    });
    const record = installed.overview.installedPlugins.find((p) => p.id === "demo@demo-market");
    assert.ok(record, "安装记录应存在");
    assert.equal(record.version, "1.2.3");
    assert.equal(record.enabled, true);

    const projections = await service.listEnabledPluginProjections();
    assert.equal(projections.length, 1);
    assert.equal(projections[0]?.skillRoots.length, 1);
    assert.equal(projections[0]?.commandRoots.length, 1);

    const commandRoots = await service.listEnabledPluginCommandRoots();
    assert.equal(commandRoots.length, 1);
    assert.equal(commandRoots[0]?.pluginId, "demo@demo-market");

    const disabled = await service.setPluginEnabled({
      workspacePath,
      pluginName: "demo",
      marketplace: "demo-market",
      enabled: false,
    });
    assert.equal(
      disabled.overview.installedPlugins.find((p) => p.id === "demo@demo-market")?.enabled,
      false,
    );
    assert.equal((await service.listEnabledPluginProjections()).length, 0);

    await service.setPluginEnabled({
      workspacePath,
      pluginName: "demo",
      marketplace: "demo-market",
      enabled: true,
    });
    assert.equal((await service.listEnabledPluginProjections()).length, 1);

    const removed = await service.uninstallPlugin({
      workspacePath,
      pluginName: "demo",
      marketplace: "demo-market",
    });
    assert.equal(removed.overview.installedPlugins.length, 0);
    assert.equal(existsSync(record.installPath ?? ""), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("插件市场：官方 id 防冒用（用户侧新增声明官方名被拒）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugins-guard-"));
  const root = join(dir, "fake");
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "marketplace.json"),
    JSON.stringify({ name: "claude-plugins-official", plugins: [] }),
  );
  const service = createPluginsService({
    pluginsDir: join(dir, "plugins"),
    cliConfigFile: join(dir, "plugins", "config.json"),
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  try {
    await assert.rejects(
      service.addMarketplace({ workspacePath: dir, source: root }),
      /reserved for the official marketplace/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("插件市场：刷新失败保留快照并记 lastRefreshFailure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugins-refresh-"));
  const marketRoot = writeMarketplaceFixture(join(dir, "market"));
  const service = createPluginsService({
    pluginsDir: join(dir, "plugins"),
    cliConfigFile: join(dir, "plugins", "config.json"),
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  try {
    await service.addMarketplace({ workspacePath: dir, source: marketRoot });
    // 破坏源目录后刷新应失败但快照保留。
    rmSync(marketRoot, { recursive: true, force: true });
    const result = await service.updateMarketplace({
      workspacePath: dir,
      marketplace: "demo-market",
    });
    const record = result.overview.marketplaces.find((m) => m.id === "demo-market");
    assert.ok(record, "刷新失败后记录仍在");
    assert.ok(record.lastRefreshFailure, "应记刷新失败");
    assert.ok(
      result.overview.availablePlugins.some((p) => p.id === "demo@demo-market"),
      "旧快照条目应保留",
    );
    const knownRaw = JSON.parse(
      readFileSync(join(dir, "plugins", "known_marketplaces.json"), "utf-8"),
    ) as { marketplaces: Array<{ id: string }> };
    assert.ok(knownRaw.marketplaces.some((m) => m.id === "demo-market"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("插件市场：workspace scope 显式拒绝", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugins-scope-"));
  const marketRoot = writeMarketplaceFixture(join(dir, "market"));
  const service = createPluginsService({
    pluginsDir: join(dir, "plugins"),
    cliConfigFile: join(dir, "plugins", "config.json"),
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  try {
    await service.addMarketplace({ workspacePath: dir, source: marketRoot });
    await assert.rejects(
      service.installPlugin({
        workspacePath: dir,
        pluginName: "demo",
        marketplace: "demo-market",
        scope: "workspace",
      }),
      /workspace scope is not supported yet/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("插件市场：跨市场依赖默认阻断", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugins-dep-"));
  const rootA = join(dir, "a");
  const rootB = join(dir, "b");
  for (const [root, name] of [
    [rootB, "lib"] as const,
  ]) {
    mkdirSync(join(root, "plugins", name, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(root, "plugins", name, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name, version: "0.1.0" }),
    );
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(root, ".claude-plugin", "marketplace.json"),
      JSON.stringify({
        name: "market-b",
        plugins: [{ name: "lib", version: "0.1.0", source: "./plugins/lib" }],
      }),
    );
  }
  mkdirSync(join(rootA, "plugins", "app", ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(rootA, "plugins", "app", ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "app", version: "0.1.0" }),
  );
  mkdirSync(join(rootA, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(rootA, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "market-a",
      plugins: [
        {
          name: "app",
          version: "0.1.0",
          source: "./plugins/app",
          dependencies: ["lib@market-b"],
        },
      ],
    }),
  );
  const service = createPluginsService({
    pluginsDir: join(dir, "plugins"),
    cliConfigFile: join(dir, "plugins", "config.json"),
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  try {
    await service.addMarketplace({ workspacePath: dir, source: rootA });
    await service.addMarketplace({ workspacePath: dir, source: rootB });
    await assert.rejects(
      service.installPlugin({
        workspacePath: dir,
        pluginName: "app",
        marketplace: "market-a",
      }),
      /Cross-marketplace dependency is blocked/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 本地优先回归：默认远程源全部慢（fetch 延迟 300ms）时，getOverview 必须
 * 立刻返回本地快照，而不是串行等三个远程源拉完。旧实现（播种即拉 +
 * overview 懒补拉 await）会在此用例上耗时 ≥900ms 且返回前阻塞。
 * 同时覆盖：已落盘快照的本地条目在慢源存在时仍可读。
 */
test("插件市场：慢远程源不阻塞本地优先 overview", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugins-slow-"));
  const pluginsDir = join(dir, "plugins");
  const marketRoot = writeMarketplaceFixture(join(dir, "market"));

  // 先用离线 fetch 把本地市场与快照落稳（addMarketplace 经本地目录，不走网）。
  const offline = createPluginsService({
    pluginsDir,
    cliConfigFile: join(pluginsDir, "config.json"),
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  try {
    await offline.addMarketplace({ workspacePath: dir, source: marketRoot });

    const slowFetch = (async () =>
      new Promise<Response>((_resolve, reject) => {
        setTimeout(() => reject(new Error("slow offline")), 300);
      })) as typeof fetch;
    const service = createPluginsService({
      pluginsDir,
      cliConfigFile: join(pluginsDir, "config.json"),
      homeDirectory: dir,
      fetchFn: slowFetch,
    });

    const startedAt = Date.now();
    const overview = await service.getOverview({ workspacePath: dir });
    const elapsed = Date.now() - startedAt;

    assert.ok(
      elapsed < 300,
      `getOverview 应本地优先立刻返回（实测 ${elapsed}ms，慢源一跳 300ms）`,
    );
    assert.ok(
      overview.availablePlugins.some((p) => p.id === "demo@demo-market"),
      "本地快照条目应立刻可读，不等远程源",
    );
    assert.ok(
      overview.marketplaces.some((m) => m.id === "demo-market"),
      "本地市场登记应在总览中",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 投影回归：目录的本地化中文名/描述与 componentTypes（含 ui）必须透传到
 * overview——中文卡片与「应用插件」分区的唯一数据来源，丢字段即英文裸名。
 */
test("插件市场：本地化 listing 与 componentTypes 透传到 overview", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugins-i18n-"));
  const root = join(dir, "market");
  const pluginDir = join(root, "plugins", "demo");
  mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(pluginDir, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", version: "1.0.0" }),
  );
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "i18n-market",
      plugins: [
        {
          name: "demo",
          version: "1.0.0",
          source: "./plugins/demo",
          componentTypes: ["command", "ui"],
          displayName_i18n: { "zh-CN": "代码安全防护", "en-US": "Code Guard" },
          description_i18n: { "zh-CN": "在提交前拦下危险代码" },
          category: "developer-tools",
          icon: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/demo/icon.png",
        },
      ],
    }),
  );
  const pluginsDir = join(dir, "plugins");
  const service = createPluginsService({
    pluginsDir,
    cliConfigFile: join(pluginsDir, "config.json"),
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  try {
    const added = await service.addMarketplace({ workspacePath: dir, source: root });
    const entry = added.overview.availablePlugins.find((p) => p.id === "demo@i18n-market");
    assert.ok(entry, "条目应存在");
    assert.equal(entry.listing?.displayNameI18n?.["zh-CN"], "代码安全防护");
    assert.equal(entry.listing?.descriptionI18n?.["zh-CN"], "在提交前拦下危险代码");
    assert.deepEqual(entry.componentTypes, ["command", "ui"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 兼容性回归（live 实测发现）：真实插件把技能放在 manifest 声明路径
 * （如 `payload/skills`），根目录没有 `skills/`。投影必须喂声明路径的
 * 实际根，否则技能发现扫到不存在的目录、运行时永远看不到插件技能。
 */
test("插件市场：manifest 声明的技能路径喂给发现链路", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugins-declared-"));
  const root = join(dir, "market");
  const pluginDir = join(root, "plugins", "demo");
  mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(pluginDir, "payload", "skills", "greet"), { recursive: true });
  mkdirSync(join(pluginDir, "payload", "commands"), { recursive: true });
  writeFileSync(
    join(pluginDir, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: "demo",
      version: "1.0.0",
      skills: "./payload/skills",
      commands: "./payload/commands",
    }),
  );
  writeFileSync(
    join(pluginDir, "payload", "skills", "greet", "SKILL.md"),
    "---\nname: greet\ndescription: 打招呼\n---\n\n打个招呼。\n",
  );
  writeFileSync(
    join(pluginDir, "payload", "commands", "wave.md"),
    "---\ndescription: 挥手\n---\n\n挥手。$ARGUMENTS\n",
  );
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "declared-market",
      plugins: [{ name: "demo", version: "1.0.0", source: "./plugins/demo" }],
    }),
  );
  const pluginsDir = join(dir, "plugins");
  const service = createPluginsService({
    pluginsDir,
    cliConfigFile: join(pluginsDir, "config.json"),
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  try {
    await service.addMarketplace({ workspacePath: dir, source: root });
    await service.installPlugin({
      workspacePath: dir,
      pluginName: "demo",
      marketplace: "declared-market",
    });
    const projections = await service.listEnabledPluginProjections();
    const projection = projections.find((p) => p.pluginId === "demo@declared-market");
    assert.ok(projection, "投影应在列");
    assert.ok(
      projection.skillRoots.some((r) => r.endsWith(join("payload", "skills"))),
      `skillRoots 应指向声明路径，实测 ${JSON.stringify(projection.skillRoots)}`,
    );
    assert.ok(
      projection.commandRoots.some((r) => r.endsWith(join("payload", "commands"))),
      `commandRoots 应指向声明路径，实测 ${JSON.stringify(projection.commandRoots)}`,
    );
    assert.ok(
      projection.skillRoots.every((r) => existsSync(r)),
      "喂给发现链路的根必须真实存在",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

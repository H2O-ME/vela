import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createSubagentsService,
  resolveAgentProfile,
  toRuntimeAgentProfile,
} from "@vela/services/node";
import { createPluginsService } from "../src/plugins/service.js";
import { enumeratePluginComponents } from "../src/plugins/components.js";
import { resolveEnabledPluginMcpServers } from "../src/plugins/mcp-servers.js";
import { readPluginManifestFromRoot } from "../src/plugins/manifest.js";
import { resolvePluginStorePaths, installedPluginPath } from "../src/plugins/store.js";
import { listCustomCommands } from "../src/custom-commands.js";

function failingFetch(): typeof fetch {
  return (async () => {
    throw new Error("offline");
  }) as typeof fetch;
}

function writeRuntimePluginFixture(root: string): string {
  const pluginDir = join(root, "plugins", "runtime-demo");
  for (const dir of [
    join(pluginDir, ".zcode-plugin"),
    join(pluginDir, "skills", "hello"),
    join(pluginDir, "commands"),
    join(pluginDir, "agents"),
    join(pluginDir, "hooks"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(
    join(pluginDir, ".zcode-plugin", "plugin.json"),
    JSON.stringify({
      name: "runtime-demo",
      version: "1.0.0",
      description: "插件运行期接线测试",
      skills: "skills",
      commands: "commands",
      agents: "agents",
      userConfig: { label: { type: "string", default: "demo-label" } },
      mcpServers: {
        main: {
          type: "stdio",
          command: "node",
          args: ["${ZCODE_PLUGIN_ROOT}/server.mjs", "--label", "${user_config.label}"],
          cwd: "${ZCODE_PROJECT_DIR}",
          env: {
            DATA_DIR: "${CLAUDE_PLUGIN_DATA}",
            WORK_ROOT: "${CLAUDE_PROJECT_DIR}",
            ROOT_ALIAS: "${CLAUDE_PLUGIN_ROOT}",
          },
        },
      },
    }),
  );
  writeFileSync(
    join(pluginDir, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        extra: {
          type: "http",
          url: "https://example.test/mcp",
          headers: { "X-Plugin": "${ZCODE_PLUGIN_ROOT}" },
        },
      },
    }),
  );
  writeFileSync(
    join(pluginDir, "hooks", "hooks.json"),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node hook.js" }] }],
      },
    }),
  );
  writeFileSync(
    join(pluginDir, "skills", "hello", "SKILL.md"),
    "---\nname: hello\ndescription: hello skill\n---\n\nhello\n",
  );
  writeFileSync(
    join(pluginDir, "commands", "wave.md"),
    "---\ndescription: wave command\n---\n\nwave $ARGUMENTS\n",
  );
  writeFileSync(
    join(pluginDir, "agents", "helper.md"),
    "---\nname: helper\ndescription: plugin helper\ntools: Read, Grep\n---\n\nYou help.\n",
  );
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "demo-market",
      plugins: [
        {
          name: "runtime-demo",
          description: "插件运行期接线测试",
          version: "1.0.0",
          source: "./plugins/runtime-demo",
        },
      ],
    }),
  );
  return root;
}

test("插件运行期投影：MCP 解析、变量替换与启停联动", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugin-runtime-"));
  const pluginsDir = join(dir, "userData", "plugins");
  const cliConfigFile = join(pluginsDir, "config.json");
  const workspacePath = join(dir, "workspace");
  mkdirSync(workspacePath, { recursive: true });
  const marketRoot = writeRuntimePluginFixture(join(dir, "market"));
  const service = createPluginsService({
    pluginsDir,
    cliConfigFile,
    homeDirectory: dir,
    fetchFn: failingFetch(),
  });
  try {
    await service.addMarketplace({ workspacePath, source: marketRoot });
    await service.installPlugin({
      workspacePath,
      pluginName: "runtime-demo",
      marketplace: "demo-market",
    });
    const paths = resolvePluginStorePaths(pluginsDir);
    const resolve = () =>
      resolveEnabledPluginMcpServers({
        paths,
        storageRoot: pluginsDir,
        cliConfigFile,
        projectDirectory: workspacePath,
      });
    const resolution = await resolve();
    assert.deepEqual(resolution.diagnostics, []);
    const pluginRoot = join(pluginsDir, "cache", "demo-market", "runtime-demo", "1.0.0");
    const servers = Object.fromEntries(
      resolution.servers.map((server) => [server.serverName, server]),
    );
    assert.deepEqual(Object.keys(servers).sort(), [
      "plugin:runtime-demo:extra",
      "plugin:runtime-demo:main",
    ]);
    const main = servers["plugin:runtime-demo:main"]!;
    assert.equal(main.pluginId, "runtime-demo@demo-market");
    assert.deepEqual(main.config, {
      type: "stdio",
      command: "node",
      args: [`${pluginRoot}/server.mjs`, "--label", "demo-label"],
      cwd: workspacePath,
      env: {
        DATA_DIR: join(pluginsDir, "data", "runtime-demo@demo-market"),
        WORK_ROOT: workspacePath,
        ROOT_ALIAS: pluginRoot,
      },
    });
    const extra = servers["plugin:runtime-demo:extra"]!;
    assert.deepEqual(extra.config, {
      type: "http",
      url: "https://example.test/mcp",
      headers: { "X-Plugin": pluginRoot },
    });

    // 组件枚举必须把 .mcp.json 与 hooks/hooks.json 合并进详情。
    const record = (
      await service.readStoredState()
    ).installed.find((item) => item.id === "runtime-demo@demo-market");
    assert.ok(record);
    const rootPath = installedPluginPath(pluginsDir, record);
    const loaded = await readPluginManifestFromRoot(rootPath);
    const groups = await enumeratePluginComponents(rootPath, loaded?.manifest ?? null);
    const kinds = Object.fromEntries(groups.map((group) => [group.kind, group.items.map((item) => item.name)]));
    assert.deepEqual(kinds.agent, ["helper"]);
    assert.deepEqual(kinds.command, ["wave"]);
    assert.deepEqual(kinds.skill, ["hello"]);
    assert.deepEqual(kinds.hook, ["PreToolUse"]);
    assert.deepEqual((kinds.mcp ?? []).sort(), ["extra", "main"]);

    // 插件命令根可被自定义命令发现消费。
    const commandRoots = await service.listEnabledPluginCommandRoots();
    const commands = await listCustomCommands({
      workingDirectory: workspacePath,
      homeDirectory: dir,
      extraCommandRoots: commandRoots,
    });
    assert.equal(commands.find((command) => command.name === "wave")?.pluginId, "runtime-demo@demo-market");

    // 停用插件后 MCP 投影清空。
    await service.setPluginEnabled({
      workspacePath,
      pluginName: "runtime-demo",
      marketplace: "demo-market",
      enabled: false,
    });
    assert.equal((await resolve()).servers.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("插件子智能体：规范名 + 唯一裸名别名 + 只读资源投影", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-plugin-agents-"));
  const pluginRoot = join(dir, "plugin");
  mkdirSync(join(pluginRoot, "agents"), { recursive: true });
  writeFileSync(
    join(pluginRoot, "agents", "helper.md"),
    "---\nname: helper\ndescription: plugin helper\ntools: Read\n---\n\nYou help.\n",
  );
  const userAgentsDir = join(dir, "user-agents");
  const service = createSubagentsService({
    userAgentsDir,
    stateFilePath: join(dir, "agents-state.json"),
    pluginAgentRoots: async () => [
      { pluginId: "runtime-demo@demo-market", pluginName: "runtime-demo", rootPaths: [join(pluginRoot, "agents")] },
    ],
  });
  try {
    const result = await service.list({ workspacePath: "" });
    assert.deepEqual(result.pluginAgents.map((agent) => agent.name), ["runtime-demo:helper"]);
    const resource = result.pluginAgents[0]!;
    assert.equal(resource.source, "plugin");
    assert.equal(resource.scope, "user");
    assert.equal(resource.readOnly, true);
    assert.equal(resource.pluginId, "runtime-demo@demo-market");
    assert.equal(resource.pluginName, "runtime-demo");
    assert.equal(resource.path, join(pluginRoot, "agents", "helper.md"));
    // 运行期清单同时提供规范名与唯一裸名别名；资源投影只有规范名一条。
    const names = result.agents.map((agent) => agent.name);
    assert.ok(names.includes("runtime-demo:helper"));
    assert.ok(names.includes("helper"));
    assert.equal(result.agents.filter((agent) => agent.source === "plugin").length, 2);
    const profiles = result.agents.flatMap((agent) => {
      const profile = toRuntimeAgentProfile(agent);
      return profile ? [profile] : [];
    });
    assert.equal(resolveAgentProfile("runtime-demo:helper", profiles).name, "runtime-demo:helper");
    assert.equal(resolveAgentProfile("helper", profiles).name, "helper");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

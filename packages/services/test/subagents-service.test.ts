import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  parseSubagentMarkdown,
  serializeSubagentMarkdown,
  type AgentSummary,
} from "@vela/shared";
import {
  createSubagentsService,
  toRuntimeAgentProfile,
  resolveAgentProfile,
} from "@vela/services/node";

/**
 * 子智能体服务测试。
 *
 * 钉住四条 ZCode 语义：
 * 1. 内置两项始终在运行期清单里，且只读；
 * 2. 用户/项目 Markdown profile 被发现，同名后者覆盖前者；
 * 3. `setEnabled(false)` 只写 `disabledAgentIds`，且禁用的 profile 不再进入运行时清单；
 * 4. `updateAgent` 重命名时迁移旧的禁用记录（ZCode `migrateDisabledAgentId`）。
 */

const dir = mkdtempSync(join(tmpdir(), "vela-agents-"));
process.on("exit", () => {
  rmSync(dir, { recursive: true, force: true });
});

function makeService(name: string) {
  const root = join(dir, name);
  const userAgentsDir = join(root, "agents");
  const stateFilePath = join(root, "v2", "agents-state.json");
  mkdirSync(userAgentsDir, { recursive: true });
  return {
    workspacePath: join(root, "ws"),
    userAgentsDir,
    stateFilePath,
    service: createSubagentsService({ userAgentsDir, stateFilePath }),
  };
}

function writeAgent(
  dirPath: string,
  fileName: string,
  body: { name: string; description: string; tools?: string; prompt?: string },
): void {
  mkdirSync(dirPath, { recursive: true });
  const content = [
    "---",
    `name: ${body.name}`,
    `description: ${body.description}`,
    ...(body.tools ? [`tools: ${body.tools}`] : []),
    "---",
    body.prompt ?? "You are a test agent.",
  ].join("\n");
  writeFileSync(join(dirPath, fileName), content, "utf8");
}

test("内置两项 + 用户 Markdown profile，项目同名覆盖用户", async () => {
  const env = makeService("discover");
  writeAgent(env.userAgentsDir, "reviewer.md", {
    name: "reviewer",
    description: "Reviews diffs",
    tools: "Read, Grep",
  });
  const workspaceAgentsDir = join(env.workspacePath, ".zcode", "agents");
  writeAgent(workspaceAgentsDir, "reviewer.md", {
    name: "reviewer",
    description: "Project reviewer",
  });

  const result = await env.service.list({ workspacePath: env.workspacePath });
  const names = result.agents.map((agent) => agent.name);
  assert.ok(names.includes("general-purpose"));
  assert.ok(names.includes("Explore"));
  assert.ok(names.includes("reviewer"));

  const builtIn = result.agents.find((agent) => agent.name === "Explore");
  assert.equal(builtIn?.scope, "built-in");
  assert.equal(builtIn?.readOnly, true);

  // 同名 project 覆盖 user（ZCode applyRuntimePrecedence）。
  const reviewer = result.agents.find((agent) => agent.name === "reviewer");
  assert.equal(reviewer?.scope, "workspace");
  assert.equal(reviewer?.description, "Project reviewer");
  assert.equal(reviewer?.projectPath, env.workspacePath);

  // userAgents 只给用户级**未被项目覆盖**的条目（设置页「用户」分组；
  // ZCode `list` 的 `agents.filter(source === "user")` 同行为：同名 project
  // 覆盖后，那条 user 记录已经不在运行期清单里）。
  assert.deepEqual(
    result.userAgents.map((agent) => agent.name),
    [],
  );

  // 没有项目覆盖时，user agent 出现在 userAgents 里。
  const userOnly = await env.service.list({
    workspacePath: join(env.workspacePath, "no-such-project"),
  });
  assert.deepEqual(
    userOnly.userAgents.map((agent) => agent.name),
    ["reviewer"],
  );
});

test("setEnabled 只写 disabledAgentIds，禁用后不进运行时清单", async () => {
  const env = makeService("enabled");
  writeAgent(env.userAgentsDir, "reviewer.md", {
    name: "reviewer",
    description: "Reviews diffs",
  });

  const before = await env.service.list({ workspacePath: "" });
  const reviewer = before.agents.find((agent) => agent.name === "reviewer");
  assert.ok(reviewer);
  assert.equal(reviewer.enabled, true);

  await env.service.setEnabled({ agentId: reviewer.id, enabled: false });
  const stateFile = JSON.parse(readFileSync(env.stateFilePath, "utf8")) as {
    disabledAgentIds: string[];
  };
  assert.deepEqual(stateFile.disabledAgentIds, [reviewer.id]);

  const after = await env.service.list({ workspacePath: "" });
  const disabled = after.agents.find((agent) => agent.name === "reviewer");
  assert.equal(disabled?.enabled, false);
  // 禁用的 profile 不进运行时清单（转 profile 时被过滤）。
  const runtimeProfiles = after.agents.flatMap((agent) => {
    const profile = toRuntimeAgentProfile(agent);
    return profile ? [profile] : [];
  });
  assert.equal(
    runtimeProfiles.some((profile) => profile.name === "reviewer"),
    false,
  );

  // 重新启用：删键（不是写 true）。
  await env.service.setEnabled({ agentId: reviewer.id, enabled: true });
  const reenabled = JSON.parse(readFileSync(env.stateFilePath, "utf8")) as {
    disabledAgentIds: string[];
  };
  assert.deepEqual(reenabled.disabledAgentIds, []);
});

test("updateAgent 重命名迁移禁用记录并删除旧文件", async () => {
  const env = makeService("rename");
  const created = await env.service.createAgent({
    config: {
      name: "reviewer",
      description: "Reviews diffs",
      systemPrompt: "You review diffs.",
      tools: ["Read"],
    },
  });
  await env.service.setEnabled({ agentId: created.agent.id, enabled: false });

  const renamed = await env.service.updateAgent({
    agentId: created.agent.id,
    config: {
      name: "diff-reviewer",
      description: "Reviews diffs",
      systemPrompt: "You review diffs.",
      tools: ["Read"],
    },
    oldFilePath: created.agent.path,
  });

  assert.notEqual(renamed.agent.id, created.agent.id);
  const stateFile = JSON.parse(readFileSync(env.stateFilePath, "utf8")) as {
    disabledAgentIds: string[];
  };
  // 旧 id 被替换成新 id，改名后仍保持禁用（ZCode migrateDisabledAgentId）。
  assert.deepEqual(stateFile.disabledAgentIds, [renamed.agent.id]);
  // 旧文件已删除。
  assert.throws(() => readFileSync(created.agent.path, "utf8"));
});

test("旧 profile 按实际文件名编辑，路径与身份不对应时保留两个配置", async () => {
  const env = makeService("identity");
  const config = { name: "reviewer", description: "Reviews", systemPrompt: "Review." };
  writeAgent(env.userAgentsDir, "legacy.markdown", config);
  const [legacy] = (await env.service.list({ workspacePath: "" })).userAgents;
  assert.ok(legacy);
  const other = (await env.service.createAgent({ config: { ...config, name: "writer" } })).agent;
  const original = readFileSync(other.path, "utf8");
  await assert.rejects(env.service.deleteAgent({ agentId: legacy.id, filePath: other.path }));
  await assert.rejects(env.service.updateAgent({ agentId: legacy.id, config, oldFilePath: other.path }));
  assert.equal(readFileSync(other.path, "utf8"), original);
  assert.equal((await env.service.updateAgent({ agentId: legacy.id, config })).agent.path, legacy.path);
  assert.equal((await env.service.list({ workspacePath: "" })).userAgents.length, 2);
});

test("createAgent 拒绝内置名与非法名称", async () => {
  const env = makeService("validate");
  await assert.rejects(
    env.service.createAgent({
      config: { name: "Explore", description: "x", systemPrompt: "y" },
    }),
    /reserved by a built-in agent/,
  );
  await assert.rejects(
    env.service.createAgent({
      config: { name: "ab", description: "x", systemPrompt: "y" },
    }),
    /between 3 and 50 characters/,
  );
  await assert.rejects(
    env.service.createAgent({
      config: { name: "bad name", description: "x", systemPrompt: "y" },
    }),
    /letters, numbers, and hyphens/,
  );
});

test("Markdown 解析：缺 frontmatter / 缺字段给诊断而不是抛错", () => {
  const missingFrontmatter = parseSubagentMarkdown({
    content: "# no frontmatter",
    path: "/tmp/a.md",
    scope: "user",
  });
  assert.equal(missingFrontmatter.diagnostic?.code, "agent_missing_frontmatter");

  const missingName = parseSubagentMarkdown({
    content: "---\ndescription: x\n---\nbody",
    path: "/tmp/b.md",
    scope: "user",
  });
  assert.equal(
    missingName.diagnostic?.code,
    "agent_missing_required_frontmatter",
  );

  // 序列化 → 解析往返：工具 pattern 里的 `*` 与括号要能读回。
  const content = serializeSubagentMarkdown({
    name: "reviewer",
    description: 'Reviews "diffs"',
    systemPrompt: "You review.",
    tools: ["*"],
    disallowedTools: ["Bash(git:*)"],
  });
  const parsed = parseSubagentMarkdown({
    content,
    path: "/tmp/c.md",
    scope: "user",
  });
  assert.equal(parsed.diagnostic, undefined);
  assert.deepEqual(parsed.agent?.tools, ["*"]);
  assert.deepEqual(parsed.agent?.disallowedTools, ["Bash(git:*)"]);
  assert.equal(parsed.agent?.description, 'Reviews "diffs"');
});

test("setBuiltInModelOverride 写覆盖、清空即删键，并随 list 下发", async () => {
  const env = makeService("override");

  await env.service.setBuiltInModelOverride({
    agentName: "Explore",
    modelSelection: { providerId: "p1", modelId: "m1" },
  });
  const listed = await env.service.list({ workspacePath: "" });
  const explore = listed.agents.find((agent) => agent.name === "Explore");
  assert.deepEqual(explore?.modelSelection, { providerId: "p1", modelId: "m1" });

  // 覆盖写进状态文件，且不影响其它键（禁用列表仍在）。
  const stateFile = JSON.parse(readFileSync(env.stateFilePath, "utf8")) as {
    builtInModelSelectionOverrides: Record<string, unknown>;
    disabledAgentIds: string[];
  };
  assert.deepEqual(stateFile.builtInModelSelectionOverrides, {
    Explore: { providerId: "p1", modelId: "m1" },
  });
  assert.deepEqual(stateFile.disabledAgentIds, []);

  // 清空 = 删键（不是写 undefined）。
  await env.service.setBuiltInModelOverride({ agentName: "Explore" });
  const cleared = await env.service.list({ workspacePath: "" });
  assert.equal(
    cleared.agents.find((agent) => agent.name === "Explore")?.modelSelection,
    undefined,
  );
});

test("Markdown 的 model 字段进 AgentSummary，且被运行时 profile 采用", () => {
  const content = [
    "---",
    "name: reviewer",
    "description: Reviews diffs",
    "model: p1/m1",
    "---",
    "You review.",
  ].join("\n");
  const parsed = parseSubagentMarkdown({
    content,
    path: "/tmp/reviewer.md",
    scope: "user",
  });
  assert.deepEqual(parsed.agent?.modelSelection, { providerId: "p1", modelId: "m1" });

  const profile = toRuntimeAgentProfile(parsed.agent!);
  assert.deepEqual(profile?.modelSelection, { providerId: "p1", modelId: "m1" });
});

test("resolveAgentProfile 能在候选集里找到自定义 profile", () => {
  const custom: AgentSummary = {
    id: "user:user:reviewer",
    name: "reviewer",
    description: "Reviews diffs",
    systemPrompt: "You review.",
    tools: ["Read"],
    path: "/tmp/reviewer.md",
    scope: "user",
    source: "user",
    enabled: true,
  };
  const profile = toRuntimeAgentProfile(custom);
  assert.ok(profile);
  const resolved = resolveAgentProfile("Reviewer", [profile]);
  assert.equal(resolved.name, "reviewer");
  assert.deepEqual(resolved.tools, ["Read"]);
});

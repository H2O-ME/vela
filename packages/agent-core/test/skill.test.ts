import assert from "node:assert/strict";
import { test } from "node:test";
import type { LoadedSkill, SkillPort } from "@vela/shared";
import {
  createSkillTool,
  expandSkillContextVariables,
} from "../src/tools/skill.js";
import { levenshteinDistance } from "../src/tools/levenshtein.js";
import type { ToolContext } from "../src/tool.js";

/**
 * `Skill` 工具：外壳格式、截断标记、变量替换、未知名字建议。
 *
 * 期望值全部来自 ZCode `tool/handlers/skill.ts:141-204` 的逐字实现，
 * 不是按"看起来合理"编的。
 */

const baseContext = {
  rootPath: "/repo",
  sessionId: "ses_test",
  signal: new AbortController().signal,
  reportProgress: () => undefined,
  readFileState: new Map(),
} satisfies ToolContext;

function portWith(
  skills: Record<string, Partial<LoadedSkill>>,
  names = Object.keys(skills),
): SkillPort {
  return {
    async loadSkill(request) {
      const skill = skills[request.name];
      if (!skill) throw new Error(`Unknown skill: ${request.name}`);
      return {
        name: request.name,
        content: skill.content ?? "",
        baseDirectory: skill.baseDirectory ?? "/repo/.zcode/skills/demo",
        truncated: skill.truncated ?? false,
      };
    },
    async discoverSkills() {
      return names.map((name) => ({ name }));
    },
  };
}

test("Skill 输出外壳逐字对齐（含 Base directory 两行与空行过滤）", async () => {
  const tool = createSkillTool(
    portWith({
      demo: {
        content: "Do the thing.",
        baseDirectory: "/repo/.zcode/skills/demo",
      },
    }),
  );
  const result = await tool.invoke({ skill: "demo" }, baseContext);
  assert.equal(
    result.text,
    [
      '<skill_content name="demo">',
      "# Skill: demo",
      "Do the thing.",
      "Base directory for this skill: /repo/.zcode/skills/demo",
      "Relative paths in this skill are relative to this base directory.",
      "</skill_content>",
    ].join("\n"),
  );
  assert.equal(result.isError, undefined);
});

test("截断时追加 [Skill content truncated] 标记", async () => {
  const tool = createSkillTool(
    portWith({ demo: { content: "head", truncated: true } }),
  );
  const result = await tool.invoke({ skill: "demo" }, baseContext);
  assert.match(result.text, /\[Skill content truncated\]\n<\/skill_content>$/);
});

test("${CLAUDE_SKILL_DIR} 与 ${ZCODE_SKILL_DIR} 都替换成 baseDirectory", async () => {
  assert.equal(
    expandSkillContextVariables(
      "run ${CLAUDE_SKILL_DIR}/a.sh and ${ZCODE_SKILL_DIR}/b.sh",
      "/skills/demo",
    ),
    "run /skills/demo/a.sh and /skills/demo/b.sh",
  );
  // 只替换正文；不认识的变量保持原样。
  assert.equal(
    expandSkillContextVariables("${OTHER_DIR}/x", "/s"),
    "${OTHER_DIR}/x",
  );
});

test("未知技能给出距离 ≤2 的建议，距离相同取靠前者", async () => {
  const tool = createSkillTool(portWith({}, ["alpha", "alpah", "beta"]));
  const result = await tool.invoke({ skill: "alpah" }, baseContext);
  // 精确同名但端口加载失败时不应建议自己；这里 alpah 存在于目录，
  // 端口却抛错，提示里不得出现 "Did you mean alpah"。
  assert.ok(!result.text.includes("Did you mean alpah"));
  assert.equal(result.isError, true);

  const tool2 = createSkillTool(portWith({}, ["alpha", "beta"]));
  const result2 = await tool2.invoke({ skill: "alpah" }, baseContext);
  assert.equal(result2.text, "Unknown skill: alpah. Did you mean alpha?");
});

test("距离超过 2 或长度差超过 2 不给建议", async () => {
  const tool = createSkillTool(portWith({}, ["completely-different-name"]));
  const result = await tool.invoke({ skill: "xyz" }, baseContext);
  assert.equal(result.text, "Unknown skill: xyz");
});

test("discoverSkills 失败时降级为只报找不到", async () => {
  const port: SkillPort = {
    async loadSkill() {
      throw new Error("boom");
    },
    async discoverSkills() {
      throw new Error("scan failed");
    },
  };
  const result = await createSkillTool(port).invoke(
    { skill: "nope" },
    baseContext,
  );
  assert.equal(result.text, "Unknown skill: nope");
});

test("空名字报格式非法（ZCode validateInput 同文案）", async () => {
  const tool = createSkillTool(portWith({}));
  const result = await tool.invoke({ skill: "   " }, baseContext);
  assert.equal(result.text, "Invalid skill format:    ");
});

test("旧字段 name 在运行期仍被接受", async () => {
  const tool = createSkillTool(portWith({ demo: { content: "x" } }));
  const result = await tool.invoke({ name: "demo" }, baseContext);
  assert.match(result.text, /# Skill: demo/);
});

test("Levenshtein 距离：插入/删除/替换各计 1", () => {
  assert.equal(levenshteinDistance("kitten", "sitting"), 3);
  assert.equal(levenshteinDistance("", "abc"), 3);
  assert.equal(levenshteinDistance("abc", "abc"), 0);
  assert.equal(levenshteinDistance("abc", "abd"), 1);
});

test("工具元数据：只读、可并发、不询问权限", () => {
  const tool = createSkillTool(portWith({}));
  assert.equal(tool.name, "Skill");
  assert.equal(tool.sideEffect, "read");
  assert.equal(tool.concurrentSafe, true);
  assert.equal(tool.needsApproval, false);
});

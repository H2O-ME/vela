import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SkillSummary } from "@vela/shared";
import {
  filterSkillMentionItems,
  mapSkillsToMentionItems,
} from "../src/lib/skillsMentionProvider.js";

/**
 * 技能提及 provider（照 ZCode `skillsMentionProvider`）：
 * - 只保留 enabled；
 * - 同名按 scope 优先级折叠（workspace > user），设置页仍看全集；
 * - query 本地 includes 过滤（名字与描述）。
 */

const skill = (over: Partial<SkillSummary>): SkillSummary => ({
  id: "user:demo:abc123",
  name: "demo",
  description: "演示技能",
  body: "",
  path: "/skills/demo/SKILL.md",
  scope: "user",
  enabled: true,
  ...over,
});

describe("skills mention provider mapping", () => {
  it("disabled skills are excluded", () => {
    const items = mapSkillsToMentionItems([skill({ enabled: false })]);
    assert.equal(items.length, 0);
  });

  it("same-name folds to workspace over user", () => {
    const items = mapSkillsToMentionItems([
      skill({ name: "demo", scope: "user", path: "/user/demo/SKILL.md" }),
      skill({
        id: "workspace:demo:def456",
        name: "Demo",
        scope: "workspace",
        path: "/ws/.zcode/skills/demo/SKILL.md",
      }),
    ]);
    assert.equal(items.length, 1);
    assert.equal(items[0]?.scope, "workspace");
    assert.equal(items[0]?.path, "/ws/.zcode/skills/demo/SKILL.md");
  });

  it("query filters by name and description (case-insensitive)", () => {
    const items = mapSkillsToMentionItems([
      skill({ name: "pdf-tools", description: "处理 PDF" }),
      skill({ name: "git-helper", description: "Git 助手" }),
    ]);
    assert.equal(filterSkillMentionItems(items, "PDF").length, 1);
    assert.equal(filterSkillMentionItems(items, "GIT").length, 1);
    assert.equal(filterSkillMentionItems(items, "").length, 2);
    assert.equal(filterSkillMentionItems(items, "nope").length, 0);
  });
});

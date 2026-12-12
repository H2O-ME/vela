import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildFileMentionMarkdown,
  buildSkillMentionMarkdown,
  formatSkillMentionDisplayLabel,
  mentionTextParts,
  parseMentionMarkdown,
} from "../src/lib/mentionMarkdown.js";

/**
 * 提及 markdown 序列化/解析闭环（照 ZCode `mentionMarkdown.ts`）：
 * - 文件链接型 `[$label](./path)` 与技能链接型可还原为结构化 part；
 * - 内联 `$skill` / `@path` / `/cmd` token 同样还原；
 * - 纯文本无结构时单 part 原样返回（气泡直接渲染原文）。
 */

describe("mention markdown roundtrip", () => {
  it("file link restores label and href", () => {
    const markdown = buildFileMentionMarkdown("src/lib/foo.ts", "foo.ts");
    assert.equal(markdown, "[foo.ts](./src/lib/foo.ts)");
    const parts = parseMentionMarkdown(`看 ${markdown} 好吗`);
    assert.deepEqual(parts, [
      { type: "text", text: "看 " },
      { type: "file", label: "foo.ts", href: "./src/lib/foo.ts" },
      { type: "text", text: " 好吗" },
    ]);
  });

  it("skill link restores skill label; bare $skill inline too", () => {
    const linked = buildSkillMentionMarkdown("code-review", "/skills/code-review/SKILL.md");
    assert.equal(linked, "[$code-review](/skills/code-review/SKILL.md)");
    assert.deepEqual(parseMentionMarkdown(`用 ${linked} 看看`), [
      { type: "text", text: "用 " },
      { type: "skill", label: "code-review" },
      { type: "text", text: " 看看" },
    ]);
    assert.deepEqual(parseMentionMarkdown("用 $code-review 看看"), [
      { type: "text", text: "用 " },
      { type: "skill", label: "code-review" },
      { type: "text", text: " 看看" },
    ]);
  });

  it("plain text without structure stays one text part", () => {
    assert.deepEqual(mentionTextParts("普通一句话，没有提及。"), [
      { type: "text", text: "普通一句话，没有提及。" },
    ]);
    assert.deepEqual(parseMentionMarkdown("普通文本"), [
      { type: "text", text: "普通文本" },
    ]);
  });

  it("skill display label humanizes hyphen/underscore names (ZCode formatSkillMentionDisplayLabel)", () => {
    assert.equal(formatSkillMentionDisplayLabel("code-review"), "Code Review");
    assert.equal(formatSkillMentionDisplayLabel("my_skill_name"), "My Skill Name");
    assert.equal(formatSkillMentionDisplayLabel("Already Readable"), "Already Readable");
    assert.equal(formatSkillMentionDisplayLabel("single"), "Single");
    assert.equal(formatSkillMentionDisplayLabel(""), "");
    assert.equal(formatSkillMentionDisplayLabel("  padded  "), "Padded");
  });

  it("inline @ and / tokens map to mention/command", () => {
    const parts = parseMentionMarkdown("找 @foo 和 /compact 一下");
    assert.deepEqual(
      parts.filter((p) => p.type !== "text"),
      [
        { type: "mention", label: "foo" },
        { type: "command", label: "compact" },
      ],
    );
  });
});

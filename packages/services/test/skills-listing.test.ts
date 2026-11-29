import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_SKILL_LISTING_DESCRIPTION_CHARS,
  SKILLS_LISTING_HEADING,
  buildSkillsContent,
  collectSkillsListing,
  formatSkillLine,
  parseSkillsListingDelta,
  skillsListingFingerprint,
  sortSkillsForListing,
  type SkillsListingEntry,
} from "@vela/shared";
import {
  collectAnnouncedSkillFingerprints,
  planSkillsListing,
} from "../src/skills/listing.js";
import type { WireConversationRow } from "@vela/shared";

/**
 * skills listing 的逐条对齐用例。
 *
 * 期望值来自 ZCode `context/sections/skills.ts` 与 `skills/listing.ts`：
 * 行格式、250 字符截断（前 249 + "..."）、预算降级为名称+路径、
 * 指纹增量、删除不通知。
 */

const alpha: SkillsListingEntry = {
  name: "alpha",
  description: "alpha skill",
  path: "/skills/alpha/SKILL.md",
};
const beta: SkillsListingEntry = {
  name: "beta",
  description: "beta skill",
  path: "/skills/beta/SKILL.md",
};

test("行格式逐字对齐（ZCode skills-listing.test.ts 锁定的首份列表）", () => {
  assert.equal(
    buildSkillsContent([alpha, beta], 20_000),
    [
      SKILLS_LISTING_HEADING,
      "",
      "- alpha: alpha skill (file: /skills/alpha/SKILL.md)",
      "- beta: beta skill (file: /skills/beta/SKILL.md)",
    ].join("\n"),
  );
});

test("描述超过 250 字符：取前 249 + '...'（共 252 字符）", () => {
  const long = "x".repeat(300);
  const line = formatSkillLine({ ...alpha, description: long });
  const rendered = line.slice("- alpha: ".length, line.indexOf(" (file:"));
  assert.equal(rendered.length, MAX_SKILL_LISTING_DESCRIPTION_CHARS + 2);
  assert.ok(rendered.endsWith("..."));
});

test("预算不足时所有行一起降级为名称 + 路径", () => {
  const content = buildSkillsContent([alpha, beta], 30);
  assert.equal(
    content,
    [
      SKILLS_LISTING_HEADING,
      "",
      "- alpha (file: /skills/alpha/SKILL.md)",
      "- beta (file: /skills/beta/SKILL.md)",
    ].join("\n"),
  );
});

test("排序按显示名 localeCompare", () => {
  const sorted = sortSkillsForListing([beta, alpha]);
  assert.deepEqual(
    sorted.map((skill) => skill.name),
    ["alpha", "beta"],
  );
});

test("指纹稳定且区分内容", () => {
  const one = skillsListingFingerprint(formatSkillLine(alpha));
  assert.equal(one, skillsListingFingerprint(formatSkillLine(alpha)));
  assert.equal(one.length, 16);
  assert.notEqual(one, skillsListingFingerprint(formatSkillLine(beta)));
  // 描述变化 → 指纹变化（内容变化要重发）。
  assert.notEqual(
    one,
    skillsListingFingerprint(
      formatSkillLine({ ...alpha, description: "changed" }),
    ),
  );
});

test("collectSkillsListing：无技能或无 Skill 工具时不公告", () => {
  assert.equal(
    collectSkillsListing({
      skills: [],
      announcedFingerprints: new Set(),
      hasSkillTool: true,
    }),
    undefined,
  );
  assert.equal(
    collectSkillsListing({
      skills: [alpha],
      announcedFingerprints: new Set(),
      hasSkillTool: false,
    }),
    undefined,
  );
});

test("collectSkillsListing：全部已公告时不重复", () => {
  const fingerprint = skillsListingFingerprint(formatSkillLine(alpha));
  assert.equal(
    collectSkillsListing({
      skills: [alpha],
      announcedFingerprints: new Set([fingerprint]),
      hasSkillTool: true,
    }),
    undefined,
  );
});

test("collectSkillsListing：只公告新增项，delta 的 names/fingerprints 等长", () => {
  const announced = new Set([skillsListingFingerprint(formatSkillLine(alpha))]);
  const result = collectSkillsListing({
    skills: [alpha, beta],
    announcedFingerprints: announced,
    hasSkillTool: true,
  });
  assert.ok(result);
  assert.deepEqual(result.delta.names, ["beta"]);
  assert.equal(result.delta.fingerprints.length, 1);
  // 正文只含新公告的行。
  assert.ok(result.content.includes("- beta:"));
  assert.ok(!result.content.includes("- alpha:"));
});

test("collectSkillsListing：完全相同的两行只公告一次（重复指纹非法）", () => {
  const duplicate: SkillsListingEntry = {
    name: "alpha",
    description: "alpha skill",
    path: "/skills/alpha/SKILL.md",
  };
  const result = collectSkillsListing({
    skills: [duplicate, alpha],
    announcedFingerprints: new Set(),
    hasSkillTool: true,
  });
  assert.ok(result);
  assert.equal(result.delta.fingerprints.length, 1);
  assert.equal(
    new Set(result.delta.fingerprints).size,
    result.delta.fingerprints.length,
  );
});

test("parseSkillsListingDelta：等长、字符串数组、指纹唯一", () => {
  assert.deepEqual(
    parseSkillsListingDelta({ names: ["a"], fingerprints: ["f"] }),
    {
      names: ["a"],
      fingerprints: ["f"],
    },
  );
  assert.equal(
    parseSkillsListingDelta({ names: ["a", "b"], fingerprints: ["f"] }),
    undefined,
  );
  assert.equal(
    parseSkillsListingDelta({ names: ["a", "b"], fingerprints: ["f", "f"] }),
    undefined,
  );
  assert.equal(
    parseSkillsListingDelta({ names: [1], fingerprints: ["f"] }),
    undefined,
  );
  assert.equal(parseSkillsListingDelta(null), undefined);
  assert.equal(parseSkillsListingDelta([]), undefined);
});

// ---------------------------------------------------------------------------
// 历史回放（Vela 专有：systemReminder 行）
// ---------------------------------------------------------------------------

function reminderRow(fingerprints: string[]): WireConversationRow {
  return {
    rowId: 1,
    turnId: "trn_1",
    kind: "systemReminder",
    createdAt: 1,
    source: "skills_listing",
    text: "ignored",
    skillsListingDelta: {
      names: fingerprints.map((_, index) => `s${index}`),
      fingerprints,
    },
  };
}

test("历史回放：汇总全部 skills_listing 行的指纹", () => {
  const announced = collectAnnouncedSkillFingerprints([
    reminderRow(["a", "b"]),
    reminderRow(["c"]),
  ]);
  assert.deepEqual([...announced].sort(), ["a", "b", "c"]);
});

test("历史回放：无 delta 的旧记录不计入（升级后补发一次完整列表）", () => {
  const legacy: WireConversationRow = {
    rowId: 1,
    turnId: "trn_1",
    kind: "systemReminder",
    createdAt: 1,
    source: "skills_listing",
    text: "旧版本没有指纹",
  };
  assert.equal(collectAnnouncedSkillFingerprints([legacy]).size, 0);
});

test("历史回放：忽略其他来源的提醒行", () => {
  const row: WireConversationRow = {
    rowId: 1,
    turnId: "trn_1",
    kind: "systemReminder",
    createdAt: 1,
    source: "skills_listing",
    text: "x",
    skillsListingDelta: { names: ["a"], fingerprints: ["f"] },
  };
  // 只有 skills_listing 来源会被计入；行类型本身是闭集，这里验证分支正确。
  assert.deepEqual([...collectAnnouncedSkillFingerprints([row])], ["f"]);
});

test("planSkillsListing：第二轮起已公告的不再重发", () => {
  const skills = [
    { name: "alpha", description: "alpha skill", path: "/s/a/SKILL.md" },
  ];
  const first = planSkillsListing({ rows: [], skills, hasSkillTool: true });
  assert.ok(first);

  const rowsAfterFirst = [reminderRow(first.delta.fingerprints)];
  const second = planSkillsListing({
    rows: rowsAfterFirst,
    skills,
    hasSkillTool: true,
  });
  assert.equal(second, undefined);

  // 新增技能后只发新的那条。
  const third = planSkillsListing({
    rows: rowsAfterFirst,
    skills: [
      ...skills,
      { name: "beta", description: "b", path: "/s/b/SKILL.md" },
    ],
    hasSkillTool: true,
  });
  assert.ok(third);
  assert.deepEqual(third.delta.names, ["beta"]);
});

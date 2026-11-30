import assert from "node:assert/strict";
import { test } from "node:test";
import type { WireConversationRow } from "@vela/shared";
import {
  AGENT_LISTING_ADDED_HEADING,
  AGENT_LISTING_CONCURRENCY_NOTE,
  AGENT_LISTING_INITIAL_HEADING,
  AGENT_LISTING_REMOVED_HEADING,
  collectAgentListing,
  formatAgentListingLine,
  type AgentListingProfile,
} from "@vela/shared";

/**
 * Agent 类型清单公告（ZCode `subagent/listing.ts` 的纯函数层）。
 *
 * 覆盖 ZCode 的三条不变量：
 * - 首次公告用 INITIAL 标题并带并发提示；
 * - 新增类型用 ADDED 标题，只列新增（已公告过的不重复）；
 * - 删除不导致"新增公告"，但有 removedTypes 时要告知模型类型已不可用。
 */

const GENERAL: AgentListingProfile = {
  name: "general-purpose",
  description: "General purpose agent",
  tools: ["*"],
};
const EXPLORE: AgentListingProfile = {
  name: "Explore",
  description: "Read-only search agent",
  tools: ["Bash", "Read"],
};

function reminderRow(
  delta: NonNullable<
    ReturnType<typeof collectAgentListing>
  >["agentListingDelta"],
  rowId: number,
): WireConversationRow {
  return {
    rowId,
    turnId: `turn-${rowId}`,
    kind: "systemReminder",
    createdAt: 0,
    source: "agent_listing",
    text: "x",
    agentListingDelta: delta,
  };
}

test("formatAgentListingLine 渲染 name: description (Tools: ...)", () => {
  assert.equal(
    formatAgentListingLine(EXPLORE),
    "- Explore: Read-only search agent (Tools: Bash, Read)",
  );
  assert.equal(
    formatAgentListingLine(GENERAL),
    "- general-purpose: General purpose agent (Tools: *)",
  );
});

test("首次公告：INITIAL 标题 + 并发提示 + 按名字排序", () => {
  const announcement = collectAgentListing({
    rows: [],
    profiles: [GENERAL, EXPLORE],
    hasAgentTool: true,
  });
  assert.ok(announcement);
  assert.equal(announcement.agentListingDelta.isInitial, true);
  assert.deepEqual(announcement.agentListingDelta.addedTypes, [
    "Explore",
    "general-purpose",
  ]);
  assert.match(announcement.text, new RegExp(`^${AGENT_LISTING_INITIAL_HEADING}`));
  assert.ok(announcement.text.endsWith(AGENT_LISTING_CONCURRENCY_NOTE));
});

test("没有 Agent 工具时不公告", () => {
  assert.equal(
    collectAgentListing({ rows: [], profiles: [GENERAL], hasAgentTool: false }),
    undefined,
  );
});

test("全部已公告时不重复公告", () => {
  const first = collectAgentListing({
    rows: [],
    profiles: [GENERAL, EXPLORE],
    hasAgentTool: true,
  });
  assert.ok(first);
  const again = collectAgentListing({
    rows: [reminderRow(first.agentListingDelta, 1)],
    profiles: [GENERAL, EXPLORE],
    hasAgentTool: true,
  });
  assert.equal(again, undefined);
});

test("新增类型只公告新增项，标题换成 ADDED", () => {
  const first = collectAgentListing({
    rows: [],
    profiles: [GENERAL],
    hasAgentTool: true,
  });
  assert.ok(first);
  const next = collectAgentListing({
    rows: [reminderRow(first.agentListingDelta, 1)],
    profiles: [GENERAL, EXPLORE],
    hasAgentTool: true,
  });
  assert.ok(next);
  assert.equal(next.agentListingDelta.isInitial, false);
  assert.deepEqual(next.agentListingDelta.addedTypes, ["Explore"]);
  assert.match(next.text, new RegExp(`^${AGENT_LISTING_ADDED_HEADING}`));
  // 非首次不再带并发提示（ZCode：只在 isInitial 时给一次）。
  assert.equal(next.text.includes(AGENT_LISTING_CONCURRENCY_NOTE), false);
});

test("类型被移除时告知模型，且不出现在新增列表里", () => {
  const first = collectAgentListing({
    rows: [],
    profiles: [GENERAL, EXPLORE],
    hasAgentTool: true,
  });
  assert.ok(first);
  const next = collectAgentListing({
    rows: [reminderRow(first.agentListingDelta, 1)],
    profiles: [GENERAL],
    hasAgentTool: true,
  });
  assert.ok(next);
  assert.deepEqual(next.agentListingDelta.addedTypes, []);
  assert.deepEqual(next.agentListingDelta.removedTypes, ["Explore"]);
  assert.match(next.text, new RegExp(AGENT_LISTING_REMOVED_HEADING));
  assert.match(next.text, /- Explore/);
});

test("删除已被公告记录消化：移除后再加回按新增处理", () => {
  const first = collectAgentListing({
    rows: [],
    profiles: [GENERAL, EXPLORE],
    hasAgentTool: true,
  });
  assert.ok(first);
  const removed = collectAgentListing({
    rows: [reminderRow(first.agentListingDelta, 1)],
    profiles: [GENERAL],
    hasAgentTool: true,
  });
  assert.ok(removed);
  // 回放时 removedTypes 会把名字从"已公告集合"里删掉。
  const readded = collectAgentListing({
    rows: [reminderRow(first.agentListingDelta, 1), reminderRow(removed.agentListingDelta, 2)],
    profiles: [GENERAL, EXPLORE],
    hasAgentTool: true,
  });
  assert.ok(readded);
  assert.deepEqual(readded.agentListingDelta.addedTypes, ["Explore"]);
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyContextComposition,
  contextCompositionUsageSource,
  estimateContextTokens,
  parseMcpToolName,
} from "../src/context-composition.js";

/**
 * 上下文组成分类（照 ZCode `context-composition/classifier.ts`）：
 * - 细类别 → 粗类别投影与 ZCode `USAGE_SOURCE_BY_CATEGORY` 逐项一致；
 * - skills_listing 来源归 skills 类，agent_listing 等已知提醒归
 *   reminders 细类别（投影 meta_user_context），compact 摘要归 messages；
 * - 工具按 mcp__ 前缀分系统/MCP；
 * - 无来源标记消息默认落 messages；零值类别不出现。
 */

const tool = (name: string) => ({
  name,
  description: "d".repeat(10),
  inputSchema: { type: "object" },
});

describe("context composition projection", () => {
  it("细类别投影与 ZCode 一致", () => {
    assert.equal(contextCompositionUsageSource("system_prompt"), "system_prompt");
    assert.equal(contextCompositionUsageSource("meta_user_context"), "meta_user_context");
    assert.equal(contextCompositionUsageSource("skills"), "skills");
    assert.equal(contextCompositionUsageSource("reminders"), "meta_user_context");
    assert.equal(contextCompositionUsageSource("compact_summary"), "messages");
    assert.equal(contextCompositionUsageSource("app_tool_schemas"), "system_tool_schemas");
    assert.equal(contextCompositionUsageSource("deferred_tool_schemas"), "system_tool_schemas");
  });
});

describe("classifyContextComposition", () => {
  it("系统段、工具表、历史三段各归其位，MCP 按前缀分", () => {
    const items = classifyContextComposition({
      systemPrompt: "s".repeat(100),
      tools: [tool("Read"), tool("mcp__github__list_issues")],
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: [{ type: "text", text: "world" }] },
      ],
    });
    const bySource = new Map(items.map((i) => [i.source, i.chars]));
    assert.ok((bySource.get("system_prompt") ?? 0) > 0);
    assert.ok((bySource.get("system_tool_schemas") ?? 0) > 0);
    assert.ok((bySource.get("mcp_tool_schemas") ?? 0) > 0);
    assert.ok((bySource.get("messages") ?? 0) > 0);
    // 无独立工具说明段，tool_prompt 不出现（不虚构）。
    assert.equal(bySource.has("tool_prompt"), false);
    // 顺序与 ZCode CONTEXT_USAGE_SOURCE_ORDER 一致。
    const order = items.map((i) => i.source);
    assert.deepEqual(order, [
      "system_prompt",
      "system_tool_schemas",
      "mcp_tool_schemas",
      "messages",
    ]);
  });

  it("skills_listing 来源归 skills 类，agent_listing 归其他（meta），摘要归消息", () => {
    const items = classifyContextComposition({
      systemPrompt: "sys",
      tools: [],
      messages: [
        { role: "user", content: "<system-reminder>\nskill list\n</system-reminder>" },
        { role: "user", content: "<system-reminder>\nagent list\n</system-reminder>" },
        { role: "user", content: "summary text" },
        { role: "user", content: "plain" },
      ],
      messageSources: ["skills_listing", "agent_listing", "compact_summary", undefined],
    });
    const bySource = new Map(items.map((i) => [i.source, i.chars]));
    assert.ok((bySource.get("skills") ?? 0) > 0);
    assert.ok((bySource.get("meta_user_context") ?? 0) > 0);
    assert.ok((bySource.get("messages") ?? 0) > 0);
  });

  it("空输入只剩系统段；MCP 前缀解析同 ZCode", () => {
    const items = classifyContextComposition({
      systemPrompt: "only system",
      tools: [],
      messages: [],
    });
    assert.deepEqual(items.map((i) => i.source), ["system_prompt"]);
    assert.deepEqual(parseMcpToolName("mcp__github__list_issues"), {
      serverName: "github",
      toolName: "list_issues",
    });
    assert.equal(parseMcpToolName("Read"), undefined);
    assert.equal(parseMcpToolName("mcp__onlyone"), undefined);
  });

  it("estimateTokens 中文双权重（ZCode 同口径）", () => {
    // 6 个中文字符 = 12 计量字符 / 3 = 4；3 个英文 = 1。
    assert.equal(estimateContextTokens("你好世界你好"), 4);
    assert.equal(estimateContextTokens("abc"), 1);
  });
});

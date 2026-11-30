import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_TOOL_NAME,
  TASK_TOOL_NAME,
  formatLocalAgentTaskNotification,
  formatLocalAgentOutcome,
  type SubagentPort,
  type SubagentIdentity,
} from "@vela/shared";
import { createAgentTools } from "../src/tools/agent.js";
import type { ToolContext } from "../src/tool.js";

function fakePort(): SubagentPort & { starts: unknown[] } {
  const starts: unknown[] = [];
  let seq = 0;
  return {
    starts,
    async start(request) {
      starts.push(request);
      seq += 1;
      const identity: SubagentIdentity = {
        agentId: `agent_${seq}`,
        childSessionId: `subagent_${seq}`,
        outputFile: `/tmp/agent_${seq}.txt`,
        executionId: `exec_${seq}`,
      };
      return identity;
    },
    async getTask() {
      return undefined;
    },
    async waitForTask() {
      return undefined;
    },
    async stopTask() {
      return undefined;
    },
    onCompletion() {
      return () => undefined;
    },
    async close() {},
  };
}

function ctx(): ToolContext {
  return {
    rootPath: "/repo",
    sessionId: "ses_1",
    toolCallId: "call_1",
    signal: new AbortController().signal,
    reportProgress: () => undefined,
    readFileState: new Map(),
  };
}

test("createAgentTools 返回 Agent 与 Task 两个工具，均免审批", () => {
  const tools = createAgentTools(fakePort());
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [AGENT_TOOL_NAME, TASK_TOOL_NAME],
  );
  for (const tool of tools) {
    assert.equal(tool.needsApproval, false);
    assert.equal(tool.sideEffect, "execute");
  }
});

test("Agent 工具后台启动：返回 async_launched 文本，port 收到正确 request", async () => {
  const port = fakePort();
  const [agent] = createAgentTools(port);
  const result = await agent!.invoke(
    { description: "研究 X", prompt: "查清楚 X", subagent_type: "Explore" },
    ctx(),
  );
  assert.match(result.text, /Agent launched in background/);
  assert.match(result.text, /agentId: agent_1/);
  assert.match(result.text, /You will be notified/);
  const request = port.starts[0] as { agentType: string; description: string; prompt: string; parentToolCallId: string };
  assert.equal(request.agentType, "Explore");
  assert.equal(request.description, "研究 X");
  assert.equal(request.prompt, "查清楚 X");
  assert.equal(request.parentToolCallId, "call_1");
});

test("Agent 工具缺省 subagent_type 为 general-purpose", async () => {
  const port = fakePort();
  const [agent] = createAgentTools(port);
  await agent!.invoke({ description: "d", prompt: "p" }, ctx());
  const request = port.starts[0] as { agentType: string };
  assert.equal(request.agentType, "general-purpose");
});

test("task-notification 格式与 ZCode local_agent 分支字段顺序一致", () => {
  const text = formatLocalAgentTaskNotification({
    taskId: "agent_1",
    toolUseId: "call_1",
    status: "completed",
    description: "研究 X",
    summary: 'Agent "研究 X" finished',
    result: "结论 & <细节>",
  });
  assert.match(text, /^<task-notification>\n<task-id>agent_1<\/task-id>/);
  assert.match(text, /<tool-use-id>call_1<\/tool-use-id>/);
  assert.match(text, /<status>completed<\/status>/);
  assert.match(text, /<summary>Agent "研究 X" finished<\/summary>/);
  assert.match(text, /<result>结论 &amp; &lt;细节&gt;<\/result>/);
  assert.match(text, /<\/task-notification>$/);
});

test("formatLocalAgentOutcome 三种终态措辞", () => {
  assert.equal(formatLocalAgentOutcome({ status: "completed" }), "finished");
  assert.equal(formatLocalAgentOutcome({ status: "failed", error: "boom" }), "failed: boom");
  assert.equal(formatLocalAgentOutcome({ status: "killed", stoppedBy: "user" }), "was stopped by user");
  assert.equal(formatLocalAgentOutcome({ status: "killed", stoppedBy: "model" }), "was stopped by ZCode");
});

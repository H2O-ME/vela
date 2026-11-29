#!/usr/bin/env node
/**
 * 测试用最小 MCP stdio 服务器。
 *
 * 手写 JSON-RPC（换行分隔）而不引 SDK server 包：
 * 适配器测试要验证的是**客户端行为**（握手、列表、调用、断连），
 * 不是服务器实现；手写协议能让"服务器说了什么"完全可控，也避免为测试
 * 引入一个生产依赖。
 *
 * 只实现客户端会用到的四个方法：initialize / tools/list / tools/call / ping。
 */

import { createInterface } from "node:readline";

const PROTOCOL_VERSION = "2024-11-05";

const tools = [
  {
    name: "echo",
    description: "Echo the provided text",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "fail",
    description: "Always return an MCP tool error",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "env",
    description:
      "Return whether VELA_TEST_SECRET is visible to the child process",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "refresh",
    description: "Register the extra tool and broadcast tools/list_changed",
    inputSchema: { type: "object", properties: {} },
  },
];

/** refresh 调用后注册新工具并广播 list_changed，供客户端刷新测试使用。 */
function registerExtraTool() {
  if (tools.some((tool) => tool.name === "extra")) return;
  tools.push({
    name: "extra",
    description: "Appears after the refresh tool is called",
    inputSchema: { type: "object", properties: {} },
  });
  send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  if (line.trim().length === 0) return;

  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }

  const isRequest = message.id !== undefined && message.id !== null;

  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "vela-echo-server", version: "0.0.1" },
      },
    });
    return;
  }

  if (message.method === "notifications/initialized") {
    return;
  }

  if (message.method === "ping") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }

  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools } });
    return;
  }

  if (message.method === "tools/call") {
    const name = message.params?.name;
    const args = message.params?.arguments ?? {};

    if (name === "fail") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: "boom" }], isError: true },
      });
      return;
    }

    if (name === "env") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          content: [
            {
              type: "text",
              text:
                process.env.VELA_TEST_SECRET === undefined
                  ? "absent"
                  : "leaked",
            },
          ],
        },
      });
      return;
    }

    if (name === "refresh") {
      // 先广播通知再应答：通知是单行的无 id 消息，客户端按行解析互不干扰。
      registerExtraTool();
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: "registered" }] },
      });
      return;
    }

    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: String(args.text ?? "") }] },
    });
    return;
  }

  if (isRequest) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: {
        code: -32601,
        message: "Method not found: " + String(message.method),
      },
    });
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  COMMAND_CENTER_LIMITS,
  findTextMatchRanges,
  matchesCommand,
  matchesConversation,
  matchesWorkspaceFile,
  resolveQueryScope,
  scopeToPrefix,
} from "../src/commandCenter/commandCenterSearch.js";
import {
  clearCommandCenterSearchHistory,
  pushCommandCenterSearchHistory,
  readCommandCenterSearchHistory,
} from "../src/commandCenter/commandCenterSearchHistory.js";

/**
 * 命令中心纯函数层（照 ZCode `command-center/CommandCenterDialog.tsx` 的
 * `resolveQueryScope` / `matchesCommand` / `filterWorkspaceFileEntries` /
 * `findTextMatchRanges` 与 `commandCenterSearchHistory.ts`）。
 *
 * 钉住的是语义，不是实现：前缀识别、多 token AND、高亮区间合并、
 * 历史去重与上限。
 */

test("resolveQueryScope：前缀切范围，无前缀落 all 并保留原文", () => {
  assert.deepEqual(resolveQueryScope(">设置"), {
    query: "设置",
    scope: "commands",
    explicitScope: true,
  });
  assert.deepEqual(resolveQueryScope("#登录"), {
    query: "登录",
    scope: "conversations",
    explicitScope: true,
  });
  assert.deepEqual(resolveQueryScope("@readme"), {
    query: "readme",
    scope: "files",
    explicitScope: true,
  });
  // 前缀与查询之间允许空格（ZCode trimStart）。
  assert.deepEqual(resolveQueryScope("  >  mcp"), {
    query: "mcp",
    scope: "commands",
    explicitScope: true,
  });
  // 无前缀：整体 trim，scope 由调用方的标签页决定。
  assert.deepEqual(resolveQueryScope("  read me  "), {
    query: "read me",
    scope: "all",
    explicitScope: false,
  });
  // 只有前缀、没有查询内容。
  assert.deepEqual(resolveQueryScope(">"), {
    query: "",
    scope: "commands",
    explicitScope: true,
  });
});

test("scopeToPrefix：分区回到输入前缀", () => {
  assert.equal(scopeToPrefix("commands"), ">");
  assert.equal(scopeToPrefix("conversations"), "#");
  assert.equal(scopeToPrefix("files"), "@");
  assert.equal(scopeToPrefix("all"), "");
});

test("matchesCommand：空查询恒真，多 token 是 AND，大小写不敏感", () => {
  const command = {
    id: "mcp-settings",
    title: "MCP 服务器",
    keywords: ["mcp", "server", "服务器"],
  };
  assert.equal(matchesCommand(command, ""), true);
  assert.equal(matchesCommand(command, "   "), true);
  assert.equal(matchesCommand(command, "mcp"), true);
  assert.equal(matchesCommand(command, "MCP 服务"), true);
  assert.equal(matchesCommand(command, "服务器 mcp"), true);
  // 任一 token 未命中即整体不命中。
  assert.equal(matchesCommand(command, "mcp 终端"), false);
});

test("matchesWorkspaceFile：只匹配文件，空查询不返回结果", () => {
  const file = { name: "service.ts", relativePath: "src/file/service.ts", type: "file" };
  const directory = { name: "service", relativePath: "src/service", type: "directory" };
  assert.equal(matchesWorkspaceFile(file, "service"), true);
  assert.equal(matchesWorkspaceFile(file, "src service"), true);
  assert.equal(matchesWorkspaceFile(file, "file service"), true);
  assert.equal(matchesWorkspaceFile(file, "service missing"), false);
  // 空查询时 ZCode filterWorkspaceFileEntries 返回空集，这里同样不命中。
  assert.equal(matchesWorkspaceFile(file, ""), false);
  // 目录不参与文件搜索。
  assert.equal(matchesWorkspaceFile(directory, "service"), false);
});

test("matchesConversation：标题 + 项目名，NFKC 归一，空查询恒真", () => {
  const session = { title: "修复登录问题", projectName: "vela-agent" };
  assert.equal(matchesConversation(session, ""), true);
  assert.equal(matchesConversation(session, "登录"), true);
  assert.equal(matchesConversation(session, "VELA"), true);
  assert.equal(matchesConversation(session, "登录 vela"), true);
  assert.equal(matchesConversation(session, "登录 别的项目"), false);
  // 全角字符经 NFKC 归一后能命中半角写法。
  assert.equal(matchesConversation({ title: "ＡＢＣ任务", projectName: "" }, "abc"), true);
});

test("findTextMatchRanges：多 token 命中、重叠合并、按起点排序", () => {
  assert.deepEqual(findTextMatchRanges("hello world", "hello"), [
    { start: 0, end: 5 },
  ]);
  // 两个 token 各自命中。
  assert.deepEqual(findTextMatchRanges("hello world", "hello world"), [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
  ]);
  // 重叠区间合并成一个区间，不产生嵌套 mark。
  assert.deepEqual(findTextMatchRanges("abcde", "abc cde"), [
    { start: 0, end: 5 },
  ]);
  // 相邻区间（end === 下一个 start）也合并。
  assert.deepEqual(findTextMatchRanges("abcd", "ab cd"), [
    { start: 0, end: 4 },
  ]);
  // 同一 token 出现多次时全部命中。
  assert.deepEqual(findTextMatchRanges("a-a-a", "a"), [
    { start: 0, end: 1 },
    { start: 2, end: 3 },
    { start: 4, end: 5 },
  ]);
  // 空查询 / 空文本 / 无命中。
  assert.deepEqual(findTextMatchRanges("abc", ""), []);
  assert.deepEqual(findTextMatchRanges("", "abc"), []);
  assert.deepEqual(findTextMatchRanges("abc", "zzz"), []);
  // 重复 token 不重复计算（getQueryParts 去重）。
  assert.deepEqual(findTextMatchRanges("abc", "abc abc"), [
    { start: 0, end: 3 },
  ]);
});

test("COMMAND_CENTER_LIMITS 与 ZCode 常量一致", () => {
  assert.equal(COMMAND_CENTER_LIMITS.section, 3);
  assert.equal(COMMAND_CENTER_LIMITS.command, 80);
  assert.equal(COMMAND_CENTER_LIMITS.conversation, 80);
  assert.equal(COMMAND_CENTER_LIMITS.file, 80);
});

test("搜索历史：去重（大小写不敏感）、新条目在前、上限 20、可清除", () => {
  // 历史模块按 `window.localStorage` 取存储；node:test 没有 window，
  // 这里装一个内存实现（与浏览器 Storage 的 setItem/getItem 语义一致）。
  // 已有 window（jsdom 环境）时不覆盖。
  const globals = globalThis as { window?: unknown };
  if (!globals.window) {
    const store = new Map<string, string>();
    globals.window = {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    };
  }

  const workspaceKey = `test-workspace-${Date.now()}`;
  clearCommandCenterSearchHistory(workspaceKey);
  assert.deepEqual(readCommandCenterSearchHistory(workspaceKey), []);

  pushCommandCenterSearchHistory({ workspaceKey, query: "alpha", scope: "files" });
  const afterFirst = readCommandCenterSearchHistory(workspaceKey);
  assert.equal(afterFirst.length, 1);
  assert.equal(afterFirst[0]?.query, "alpha");
  assert.equal(afterFirst[0]?.scope, "files");

  // 同一查询换个大小写只保留一条，且移到最前。
  pushCommandCenterSearchHistory({ workspaceKey, query: "ALPHA", scope: "commands" });
  const afterDedupe = readCommandCenterSearchHistory(workspaceKey);
  assert.equal(afterDedupe.length, 1);
  assert.equal(afterDedupe[0]?.scope, "commands");

  // 纯前缀查询不入历史（ZCode 同判断）。
  pushCommandCenterSearchHistory({ workspaceKey, query: ">", scope: "commands" });
  pushCommandCenterSearchHistory({ workspaceKey, query: "  ", scope: "all" });
  assert.equal(readCommandCenterSearchHistory(workspaceKey).length, 1);

  // 超过 20 条时丢弃最旧的。
  for (let index = 0; index < 25; index += 1) {
    pushCommandCenterSearchHistory({
      workspaceKey,
      query: `query-${index}`,
      scope: "all",
    });
  }
  const capped = readCommandCenterSearchHistory(workspaceKey);
  assert.equal(capped.length, 20);
  assert.equal(capped[0]?.query, "query-24");

  clearCommandCenterSearchHistory(workspaceKey);
  assert.deepEqual(readCommandCenterSearchHistory(workspaceKey), []);
});

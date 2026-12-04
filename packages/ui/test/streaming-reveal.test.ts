import assert from "node:assert/strict";
import { test } from "node:test";
import type { HastElementNode } from "../src/lib/streamingReveal.js";
import {
  commitStreamingReveal,
  createStreamingRevealPlugin,
  createStreamingRevealState,
  isIncrementalRevealSource,
} from "../src/lib/streamingReveal.js";

/**
 * 流式逐字浮现的核心回归（照 ZCode `docs/streaming-markdown-reveal.md` 的 SWR01 意图）：
 * - 只认纯追加的 live delta，回填 / 切会话 / 大增量整段不动画；
 * - 每个文本单元包 span（否则 React 按序号复用 DOM，新词不会重新淡入）；
 * - 已稳定的单元标 settled，新增单元标 new 且带上错开的 delay。
 */

function textNode(value: string): HastElementNode {
  return { type: "text", value };
}

function blockWith(text: string): HastElementNode {
  return { type: "element", tagName: "p", properties: {}, children: [textNode(text)] };
}

function runPlugin(plugin: () => (tree: HastElementNode) => void, tree: HastElementNode) {
  (plugin as () => (t: HastElementNode) => void)()(tree);
}

function collectSpans(node: HastElementNode): HastElementNode[] {
  const spans: HastElementNode[] = [];
  const walk = (current: HastElementNode) => {
    if (current.tagName === "span") spans.push(current);
    for (const child of current.children ?? []) walk(child);
  };
  walk(node);
  return spans;
}

test("只有纯追加的小增量算 live delta", () => {
  assert.equal(isIncrementalRevealSource("你好", "你好世界"), true);
  assert.equal(isIncrementalRevealSource("你好世界", "你好"), false); // 回填 / 重写
  assert.equal(isIncrementalRevealSource("你", "好世界"), false); // 非前缀
  assert.equal(isIncrementalRevealSource("", "x".repeat(601)), false); // 挂载 / 大增量
});

test("首帧非增量：整段按 settled 包 span，不淡入", () => {
  const state = createStreamingRevealState();
  state.incremental = false; // 首帧
  const plugin = createStreamingRevealPlugin(state);
  const tree = blockWith("你好世界");
  runPlugin(plugin, tree);

  const spans = collectSpans(tree);
  assert.ok(spans.length >= 4, "中文按字切分成多个 span");
  for (const span of spans) {
    assert.equal((span.properties as Record<string, unknown>)["data-zcode-reveal"], "settled");
  }
});

test("追加帧：旧单元 settled，新单元 new 且 delay 递增铺开", () => {
  const state = createStreamingRevealState();
  // 模拟上一帧已提交「你好」
  state.committed = ["你好"];
  state.incremental = true;
  const plugin = createStreamingRevealPlugin(state);
  const tree = blockWith("你好世界");
  runPlugin(plugin, tree);

  const spans = collectSpans(tree);
  assert.equal(spans.length, 4);
  assert.equal((spans[0]!.properties as Record<string, unknown>)["data-zcode-reveal"], "settled");
  assert.equal((spans[1]!.properties as Record<string, unknown>)["data-zcode-reveal"], "settled");
  assert.equal((spans[2]!.properties as Record<string, unknown>)["data-zcode-reveal"], "new");
  assert.equal((spans[3]!.properties as Record<string, unknown>)["data-zcode-reveal"], "new");

  const delay2 = String((spans[2]!.properties as Record<string, unknown>).style ?? "");
  const delay3 = String((spans[3]!.properties as Record<string, unknown>).style ?? "");
  assert.match(delay2, /--zcode-reveal-delay:[\d.]+ms/);
  // 后一个单元的 delay 必须更大，突发才会被铺平而不是成块出现。
  const read = (value: string) => Number(value.match(/delay:([\d.]+)ms/)?.[1] ?? "0");
  assert.ok(read(delay3) > read(delay2), "新单元 delay 递增");
});

test("代码块内容不逐字切，整块文本保持原样", () => {
  const state = createStreamingRevealState();
  state.incremental = true;
  const plugin = createStreamingRevealPlugin(state);
  const tree: HastElementNode = {
    type: "element",
    tagName: "p",
    properties: {},
    children: [
      {
        type: "element",
        tagName: "pre",
        properties: {},
        children: [
          {
            type: "element",
            tagName: "code",
            properties: {},
            children: [textNode("const a = 1;")],
          },
        ],
      },
    ],
  };
  runPlugin(plugin, tree);
  assert.equal(collectSpans(tree).length, 0, "pre 下的文本不包 span");
});

test("commit 后 pending 清空、clock 前进（跨帧接续）", () => {
  const state = createStreamingRevealState();
  state.incremental = true;
  const plugin = createStreamingRevealPlugin(state);
  runPlugin(plugin, blockWith("你好"));
  assert.equal(state.pending.length, 1);
  commitStreamingReveal(state);
  assert.equal(state.pending.length, 0);
  assert.deepEqual(state.committed, ["你好"]);
  assert.ok(Number.isFinite(state.clock), "浮现时钟已排定");
});

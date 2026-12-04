/**
 * 流式正文逐字 / 逐词浮现。
 *
 * 完整移植 ZCode `packages/ui/src/components/ai-elements/message.tsx`（L850-1365）
 * 与 `docs/streaming-markdown-reveal.md`。核心约束：**不生成第二份可见文本**——
 * 历史上三代打字机实现都维护了随时间变长的 visibleText，元素高度逐帧增长，
 * 持续撞进 ResizeObserver 与底部跟随，全部撤回。现在 DOM 文本随源一次性写出，
 * 只有透明度在变；突发 token 通过跨帧浮现时钟铺平，不会「一批放完停住再来一批」。
 *
 * 为什么必须用 rehype 插件包 span：hast-util-to-jsx-runtime 按「标签名 + 同级序号」
 * 生成 React key。只包新词时，下一帧新词拿到的 span-0 正是上一帧旧词的 DOM 元素，
 * React 只改文字，新词不会重新淡入。全部包住后旧单元位置不变、DOM 保留，新单元
 * 出现在末尾拿到新 key，一定是新挂载元素，`@starting-style` 才会触发。
 */

type HastElementNode = {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastElementNode[];
};

/** 代码块高亮 / svg / 公式不逐字切：异步高亮会和淡入打架。行内 code 整体算一个单元。 */
const REVEAL_SKIP_TAGS = new Set(["pre", "svg", "math"]);
/** 相邻单元开始淡入的最大间隔（吐得慢时逐字可辨）。 */
const REVEAL_MAX_INTERVAL_MS = 40;
/** 最大滞后：封住单帧大批量累计延迟（streamdown 内置动画无封顶，1000 词要 40 秒）。 */
const REVEAL_MAX_LAG_MS = 250;
/** 快模型目标滞后下限：再小就没有缓冲，突发挤成一块。 */
const REVEAL_MIN_LAG_MS = 80;
/** 目标滞后 ≈ 这么多个单元的到达时间；同时盖住批间空档。 */
const REVEAL_LAG_UNITS = 6;
const REVEAL_LAG_GAP_FACTOR = 1.5;
/** 队列超滞后时每批至少铺开这么久，逐步回落、不同时起跳。 */
const REVEAL_MIN_SPREAD_MS = 15;
/** 间隔超过它视为停顿，不更新到达速度。 */
const REVEAL_PAUSE_MS = 300;
const REVEAL_RATE_ALPHA = 0.3;
const REVEAL_MIN_GAP_MS = 10;
/** 还没有速度参照时，按一帧估这批单元的到达间隔（Vela rAF 约 16ms，取 30 偏保守）。 */
const REVEAL_FIRST_WINDOW_MS = 30;
/** 单帧增量超过它就不是 live delta，而是挂载 / 回填 / 切会话，整条消息不动画。 */
const REVEAL_MAX_DELTA_CHARS = 600;
/** 前面的 block 被 streamdown memo 冻结，只记最近若干条。 */
const REVEAL_COMMITTED_BLOCK_CAP = 16;
/** 同一 block 下一版可能改写末尾几个字符（尾随空白 / remend 补全），允许的尾部分叉。 */
const REVEAL_TAIL_SLACK_CHARS = 8;
const REVEAL_WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const REVEAL_FALLBACK_WORD_RE = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
const REVEAL_CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

let cachedWordSegmenter: Intl.Segmenter | null | undefined;

function getWordSegmenter(): Intl.Segmenter | null {
  if (cachedWordSegmenter !== undefined) return cachedWordSegmenter;
  cachedWordSegmenter =
    typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "word" })
      : null;
  return cachedWordSegmenter;
}

/** 拉丁文按词、中日文按字。ICU 会把「拍板」切成一块，含中日文的片段再按码点拆。 */
function segmentRevealUnits(text: string): string[] {
  const segmenter = getWordSegmenter();
  const words = segmenter
    ? Array.from(segmenter.segment(text), ({ segment }) => segment)
    : (text.match(REVEAL_FALLBACK_WORD_RE) ?? [text]);
  const units: string[] = [];
  for (const word of words) {
    if (REVEAL_CJK_RE.test(word)) units.push(...Array.from(word));
    else units.push(word);
  }
  return units;
}

export type StreamingRevealState = {
  committed: string[];
  pending: string[];
  /** 最后一个已排定单元的开始时间（performance.now 时间线），跨帧接续节奏。 */
  clock: number;
  /** 到达速度（单元/ms）EWMA。 */
  rate: number | undefined;
  /** 相邻两批到达间隔 EWMA。 */
  gap: number | undefined;
  arrival: number;
  pendingSchedules: Map<string, RevealPlan>;
  incremental: boolean;
};

type RevealPlan = { now: number; start: number; interval: number; end: number; count: number };

export function createStreamingRevealState(): StreamingRevealState {
  return {
    committed: [],
    pending: [],
    clock: Number.NEGATIVE_INFINITY,
    rate: undefined,
    gap: undefined,
    arrival: Number.NEGATIVE_INFINITY,
    pendingSchedules: new Map(),
    incremental: false,
  };
}

/** 非前缀变化 = snapshot 回填 / 切会话 / 模型重写，整段按已稳定处理，绝不裁剪正文。 */
export function isIncrementalRevealSource(previous: string, next: string): boolean {
  return (
    next.length > previous.length &&
    next.length - previous.length <= REVEAL_MAX_DELTA_CHARS &&
    next.startsWith(previous)
  );
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) index += 1;
  return index;
}

/**
 * entry 是不是 text 这个 block 的旧版本。规则宁严勿宽：短文本对任何公共前缀都成立，
 * 尾巴里出现字词就说明是另一段内容（有序/无序列表首行曾因此被误判，整段不动画）。
 */
function revealPredecessorLength(text: string, entry: string): number {
  const prefix = commonPrefixLength(text, entry);
  if (prefix === 0) return 0;
  const tail = entry.slice(prefix);
  return tail.length <= REVEAL_TAIL_SLACK_CHARS && !REVEAL_WORD_CHAR_RE.test(tail) ? prefix : 0;
}

function resolveRevealedLength(blockText: string, committed: readonly string[]): number {
  let revealed = 0;
  for (const entry of committed) {
    revealed = Math.max(revealed, revealPredecessorLength(blockText, entry));
  }
  return revealed;
}

/** 提交时序：streamdown 在 effect 里用 startTransition 更新 block，这里提交上一帧记下的 pending。 */
export function commitStreamingReveal(state: StreamingRevealState): void {
  if (state.pendingSchedules.size > 0) {
    let count = 0;
    let arrival = Number.NEGATIVE_INFINITY;
    for (const planned of state.pendingSchedules.values()) {
      state.clock = Math.max(state.clock, planned.end);
      count += planned.count;
      arrival = Math.max(arrival, planned.now);
    }
    state.pendingSchedules.clear();
    // 停顿后第一批沿用旧速度：否则停顿会把速度估成极慢，突发整句又被按慢节奏排满。
    const gap = arrival - state.arrival;
    if (gap <= REVEAL_PAUSE_MS) {
      const instant = count / Math.max(gap, REVEAL_MIN_GAP_MS);
      state.rate =
        state.rate === undefined ? instant : state.rate + (instant - state.rate) * REVEAL_RATE_ALPHA;
      state.gap = state.gap === undefined ? gap : state.gap + (gap - state.gap) * REVEAL_RATE_ALPHA;
    }
    state.arrival = arrival;
  }
  if (state.pending.length === 0) return;
  let committed = state.committed;
  for (const text of state.pending) {
    if (text.length === 0) continue;
    // 新文本覆盖它的旧版本（同一条规则），既省名额也避免日后被误认成别的 block 的旧版本。
    committed = committed.filter((entry) => revealPredecessorLength(text, entry) === 0);
    committed.push(text);
  }
  state.committed = committed.slice(-REVEAL_COMMITTED_BLOCK_CAP);
  state.pending = [];
}

type RevealSlot =
  | { kind: "text"; parent: HastElementNode; index: number; start: number; units: string[] }
  | { kind: "element"; node: HastElementNode; start: number }
  | { kind: "marker"; node: HastElementNode; start: number };

type RevealSchedule = { now: number; start: number; interval: number };

function mergeRevealProperties(node: HastElementNode, extra: Record<string, string>) {
  const existingStyle = node.properties?.style;
  node.properties = {
    ...node.properties,
    ...extra,
    ...(typeof existingStyle === "string" && existingStyle && extra.style
      ? { style: `${existingStyle};${extra.style}` }
      : {}),
  };
}

function collectHastText(node: HastElementNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(collectHastText).join("");
}

function isMathCodeElement(node: HastElementNode): boolean {
  const className = node.properties?.className;
  return (
    Array.isArray(className) &&
    className.some((name) => name === "language-math" || name === "math-inline")
  );
}

function clampRevealMs(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * 给本帧新到的单元排期：接在上一批最后一个单元之后，铺到「现在 + 滞后」之前。
 * 吐得慢按上限逐字；积压变多自动缩短间隔；队列超滞后时每批仍至少铺开一段逐步回落。
 */
function planRevealSchedule(
  state: StreamingRevealState,
  blockText: string,
  count: number,
): RevealSchedule {
  const now = performance.now();
  // 同一 block 提交前又渲染一次（transition 被打断）时沿用已排期，否则延迟翻倍。
  const planned = state.pendingSchedules.get(blockText);
  if (planned) return { now, start: planned.start, interval: planned.interval };
  let clock = state.clock;
  for (const [key, entry] of state.pendingSchedules) {
    if (blockText.startsWith(key)) state.pendingSchedules.delete(key);
    else clock = Math.max(clock, entry.end);
  }
  const perUnit = state.rate !== undefined ? 1 / state.rate : REVEAL_FIRST_WINDOW_MS / count;
  const lag = clampRevealMs(
    Math.max(REVEAL_LAG_UNITS * perUnit, REVEAL_LAG_GAP_FACTOR * (state.gap ?? 0)),
    REVEAL_MIN_LAG_MS,
    REVEAL_MAX_LAG_MS,
  );
  const tail = Math.max(clock, now);
  const ceiling = Math.max(0, now + REVEAL_MAX_LAG_MS - tail);
  const available = Math.min(ceiling, Math.max(now + lag - tail, REVEAL_MIN_SPREAD_MS));
  const interval = Math.min(REVEAL_MAX_INTERVAL_MS, available / count);
  const start = Math.max(now, clock + interval);
  state.pendingSchedules.set(blockText, {
    now,
    start,
    interval,
    end: start + (count - 1) * interval,
    count,
  });
  return { now, start, interval };
}

let streamingRevealPluginSeq = 0;

/**
 * 插件实例按消息保持引用稳定（streamdown Block 按引用比 rehypePlugins）。
 * 函数名必须唯一：streamdown 的 unified processor 缓存按插件 function name 做 key，
 * 同名会让所有消息共用第一条的插件实例与已结束状态，表现为只有第一条有动画。
 */
export function createStreamingRevealPlugin(state: StreamingRevealState) {
  const plugin = function streamingRevealRehypePlugin() {
    return (tree: HastElementNode) => {
      const slots: RevealSlot[] = [];
      const blockTexts: string[] = [];
      let offset = 0;

      const walk = (node: HastElementNode, skip: boolean) => {
        const children = node.children;
        if (!children) return;
        for (let index = 0; index < children.length; index += 1) {
          const child = children[index];
          if (child === undefined) continue;
          if (child.type === "text") {
            const value = child.value ?? "";
            if (value.length === 0) continue;
            if (!skip) {
              slots.push({
                kind: "text",
                parent: node,
                index,
                start: offset,
                units: segmentRevealUnits(value),
              });
            }
            blockTexts.push(value); // 跳过的文本也占偏移，前缀比较要和渲染顺序一致。
            offset += value.length;
            continue;
          }
          const tagName = child.tagName;
          const childSkip = skip || (tagName !== undefined && REVEAL_SKIP_TAGS.has(tagName));
          // li 圆点是 ::marker 伪元素，包不到 span，当成一个单元排在第一个字之前。
          if (!childSkip && tagName === "li") {
            slots.push({ kind: "marker", node: child, start: offset });
          }
          // 行内 code 整体淡入；pre>code 已由 pre 跳过。行内公式随后被替换，只计偏移。
          if (!childSkip && tagName === "code") {
            const text = collectHastText(child);
            if (text.length === 0) continue;
            if (!isMathCodeElement(child)) {
              slots.push({ kind: "element", node: child, start: offset });
            }
            blockTexts.push(text);
            offset += text.length;
            continue;
          }
          walk(child, childSkip);
        }
      };
      walk(tree, false);

      const blockText = blockTexts.join("");
      // 即使本帧不动画也要记进度，否则下一帧会把这整段当成新增。
      state.pending.push(blockText);
      if (slots.length === 0) return;
      // 非增量帧整段算已浮现，用无穷大而非文本长度：空 li 的圆点也不会跟着淡入。
      const revealed = state.incremental
        ? resolveRevealedLength(blockText, state.committed)
        : Number.POSITIVE_INFINITY;

      let fresh = 0;
      for (const slot of slots) {
        if (slot.kind !== "text") {
          if (slot.start >= revealed) fresh += 1;
          continue;
        }
        let cursor = slot.start;
        for (const unit of slot.units) {
          if (cursor >= revealed && unit.trim().length > 0) fresh += 1;
          cursor += unit.length;
        }
      }
      const schedule = fresh > 0 ? planRevealSchedule(state, blockText, fresh) : undefined;
      let revealIndex = 0;
      const nextRevealDelay = () => {
        const delay = schedule
          ? schedule.start + revealIndex * schedule.interval - schedule.now
          : 0;
        revealIndex += 1;
        return `${delay.toFixed(1)}ms`;
      };
      const nextRevealProperties = () => ({
        "data-zcode-reveal": "new",
        style: `--zcode-reveal-delay:${nextRevealDelay()}`,
      });

      const replacements = new Map<HastElementNode, Map<number, HastElementNode[]>>();
      for (const slot of slots) {
        if (slot.kind === "marker") {
          mergeRevealProperties(
            slot.node,
            slot.start >= revealed
              ? {
                  "data-zcode-reveal-marker": "new",
                  style: `--zcode-reveal-marker-delay:${nextRevealDelay()}`,
                }
              : { "data-zcode-reveal-marker": "settled" },
          );
          continue;
        }
        if (slot.kind === "element") {
          mergeRevealProperties(
            slot.node,
            slot.start >= revealed ? nextRevealProperties() : { "data-zcode-reveal": "settled" },
          );
          continue;
        }
        let cursor = slot.start;
        const out: HastElementNode[] = [];
        for (const unit of slot.units) {
          if (unit.trim().length === 0) {
            out.push({ type: "text", value: unit });
          } else {
            out.push({
              type: "element",
              tagName: "span",
              properties:
                cursor >= revealed ? nextRevealProperties() : { "data-zcode-reveal": "settled" },
              children: [{ type: "text", value: unit }],
            });
          }
          cursor += unit.length;
        }
        if (out.length === 0) continue;
        let perParent = replacements.get(slot.parent);
        if (!perParent) {
          perParent = new Map();
          replacements.set(slot.parent, perParent);
        }
        perParent.set(slot.index, out);
      }

      // 同一 parent 多个文本节点被替换时逐个 splice 会让下标失效，按 parent 一次性重建。
      for (const [parent, perParent] of replacements) {
        const children = parent.children;
        if (!children) continue;
        const next: HastElementNode[] = [];
        for (let index = 0; index < children.length; index += 1) {
          const replacement = perParent.get(index);
          const child = children[index];
          if (replacement) next.push(...replacement);
          else if (child !== undefined) next.push(child);
        }
        parent.children = next;
      }
    };
  };
  streamingRevealPluginSeq += 1;
  Object.defineProperty(plugin, "name", {
    value: `streamingRevealRehypePlugin$${streamingRevealPluginSeq}`,
  });
  return plugin;
}

import { memo, useEffect, useMemo, useRef, type ComponentProps } from "react";
import { Streamdown, defaultRehypePlugins } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { cn } from "../lib/cn.js";
import { normalizeMessageSingleDollarMath } from "../lib/singleDollarMath.js";
import {
  commitStreamingReveal,
  createStreamingRevealPlugin,
  createStreamingRevealState,
  isIncrementalRevealSource,
} from "../lib/streamingReveal.js";
import { MarkdownCode } from "./MarkdownCode.js";
import {
  MarkdownBlockquote,
  MarkdownH1,
  MarkdownH2,
  MarkdownH3,
  MarkdownH4,
  MarkdownH5,
  MarkdownH6,
  MarkdownListItem,
  MarkdownOrderedList,
  MarkdownStrong,
  MarkdownUnorderedList,
} from "./MarkdownElements.js";
import {
  MarkdownTable,
  MarkdownTableBody,
  MarkdownTableCell,
  MarkdownTableHead,
  MarkdownTableHeader,
  MarkdownTableRow,
} from "./MarkdownTable.js";

// @streamdown/math 默认不解析 `$...$` 行内公式：块级 `$$...$$` 能渲染而
// `$c(\mathbf{r})$` 原样显示（ZCode message.tsx 同款配置）。开启单美元后
// `$5 ... $10`、`$HOME` 这类普通文本会被误判成公式，归一化见 singleDollarMath.ts。
const mathPlugin = createMathPlugin({ singleDollarTextMath: true });
const markdownPlugins = { cjk, code, math: mathPlugin };
const linkSafety = { enabled: false };

/**
 * 静态元素渲染器：排版与间距用 utility 类表达（见 MarkdownElements.tsx），
 * 与 ZCode 的 components 映射同构。只有 `code` 随 streaming 翻转身份。
 */
const markdownElementComponents = {
  h1: MarkdownH1,
  h2: MarkdownH2,
  h3: MarkdownH3,
  h4: MarkdownH4,
  h5: MarkdownH5,
  h6: MarkdownH6,
  ul: MarkdownUnorderedList,
  ol: MarkdownOrderedList,
  li: MarkdownListItem,
  blockquote: MarkdownBlockquote,
  strong: MarkdownStrong,
  table: MarkdownTable,
  thead: MarkdownTableHeader,
  tbody: MarkdownTableBody,
  tr: MarkdownTableRow,
  th: MarkdownTableHead,
  td: MarkdownTableCell,
} as const;

/**
 * 助手正文的 Markdown 渲染。
 *
 * 对齐 ZCode `components/ai-elements/message.tsx` 的 MessageResponse：
 * 同一套 Streamdown（未闭合 markdown 容错、CJK 断行、Shiki 代码高亮），
 * 正文和输入区共用 text-ui-base，段落间距由容器统一控制。
 *
 * 仅让增量 reveal 插件控制浮现，避免内置动画把历史消息一起重播。
 *
 * 元素级排版（标题、列表、代码块、表格）放在 styles.css 的 `.vela-markdown`
 * 区块：Streamdown 内置类名来自它自己的 Tailwind 扫描，不进本仓构建。
 */
export const MarkdownMessage = memo(function MarkdownMessage({
  text,
  streaming,
  className,
}: {
  text: string;
  streaming: boolean;
  className?: string;
}) {
  // components 的身份随 streaming 翻转（ZCode messageComponents 的 deps 同样
  // 含 renderStreaming）：流式期间普通代码块，完成后同一块重挂载为图表。
  // 注意不能把 streaming 以外的值放进 deps——每条 delta 都换身份会整段重挂载。
  const components = useMemo(
    () => ({
      ...markdownElementComponents,
      code: (codeProps: ComponentProps<"code"> & { node?: unknown }) => (
        <MarkdownCode {...codeProps} streaming={streaming} />
      ),
    }),
    [streaming],
  );

  // 原因/修复依据（ZCode `message.tsx:1980-2012`、`docs/streaming-markdown-reveal.md`）：
  // 突发 token 若让文本逐帧追加，元素高度持续增长会撞进 ResizeObserver 与贴底，
  // 实机表现为一卡一顿。ZCode 的做法是 DOM 文本随源一次性写出，只对新增单元
  // 用跨帧时钟排 opacity 淡入，把突发铺平。插件按消息持有、引用稳定，函数名唯一。
  const source = useMemo(() => normalizeMessageSingleDollarMath(text), [text]);
  const revealState = useMemo(createStreamingRevealState, []);
  // 首次挂载可能是正在生成中的快照，已收到的段落直接显示。
  const revealPreviousRef = useRef(source);
  const revealPlugin = useMemo(() => createStreamingRevealPlugin(revealState), [revealState]);
  // rehypePlugins 数组必须引用稳定：streamdown Block 比较器按引用比它，
  // 每帧新数组会让所有 block 失效重解析——比卡顿更糟。ZCode 同款 useMemo。
  const rehypePlugins = useMemo(
    () => [...Object.values(defaultRehypePlugins), revealPlugin],
    [revealPlugin],
  );
  if (source !== revealPreviousRef.current) {
    revealState.incremental =
      streaming && isIncrementalRevealSource(revealPreviousRef.current, source);
  }
  useEffect(() => {
    commitStreamingReveal(revealState);
    revealPreviousRef.current = source;
  });

  return (
    <Streamdown
      className={cn(
        "vela-markdown w-full min-w-0 space-y-3 text-ui-base leading-[1.65] tracking-normal [overflow-wrap:anywhere]",
        "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        className,
      )}
      mode={streaming ? "streaming" : "static"}
      parseIncompleteMarkdown={streaming}
      animated={false}
      isAnimating={false}
      linkSafety={linkSafety}
      components={components}
      plugins={markdownPlugins}
      // 显式传会覆盖 streamdown 默认插件，必须带 sanitize/harden（ZCode 同款），否则丢安全净化。
      rehypePlugins={streaming ? rehypePlugins : undefined}
      data-streaming={streaming ? "true" : undefined}
    >
      {source}
    </Streamdown>
  );
});

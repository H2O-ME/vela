import { memo, useMemo, type ComponentProps } from "react";
import { Streamdown } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import { cn } from "../lib/cn.js";
import { normalizeMessageSingleDollarMath } from "../lib/singleDollarMath.js";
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
 * 容器类名照抄它的 `text-ui-base leading-[1.75]`。
 *
 * 刻意关闭逐词浮现动画：ZCode 也为历史完成态设置 `animated={false}`，
 * 只在真实流式帧里由它自己的 reveal 插件补词；这里没有那套插件，
 * 开启内置动画会让历史消息在每次重渲染时整段闪烁。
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

  return (
    <Streamdown
      className={cn(
        "vela-markdown size-full text-ui-base leading-[1.75] tracking-wide",
        "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        className,
      )}
      mode={streaming ? "streaming" : "static"}
      parseIncompleteMarkdown={streaming}
      animated={false}
      isAnimating={false}
      linkSafety={{ enabled: false }}
      components={components}
      plugins={{ cjk, code, math: mathPlugin }}
      data-streaming={streaming ? "true" : undefined}
    >
      {normalizeMessageSingleDollarMath(text)}
    </Streamdown>
  );
});

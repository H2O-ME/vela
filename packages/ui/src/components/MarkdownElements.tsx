import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";

/**
 * Markdown 元素排版（照 ZCode `message.tsx` 的 components 映射 +
 * `markdown-list.tsx` / `markdown-blockquote.tsx`）。
 *
 * 关键点：排版与间距全部用 utility 类表达，和 Streamdown 根部的
 * `space-y-4`、`[&>*:first-child]:mt-0` 处在同一级联层。
 * 旧实现把 `p` / `h1` / `ul` / `blockquote` 的 margin 写成未分层的
 * `.vela-markdown` 元素选择器，按 CSS 级联层语义会压过所有 utilities，
 * 首段 reset 失效、轮状态行与正文之间多出 0.75em。这里改为组件类后，
 * 间距所有权回到 utilities，与 ZCode 一致。
 */

type NodeProp = { node?: unknown };

export function MarkdownH1({ className, node: _node, ...props }: ComponentProps<"h1"> & NodeProp) {
  return <h1 className={cn("mt-6 mb-2.5 leading-snug text-ui-xl font-semibold", className)} {...props} />;
}

export function MarkdownH2({ className, node: _node, ...props }: ComponentProps<"h2"> & NodeProp) {
  return <h2 className={cn("mt-6 mb-2.5 leading-snug text-ui-lg font-semibold", className)} {...props} />;
}

export function MarkdownH3({ className, node: _node, ...props }: ComponentProps<"h3"> & NodeProp) {
  return <h3 className={cn("mt-5 mb-2 text-ui-base leading-snug font-semibold", className)} {...props} />;
}

export function MarkdownH4({ className, node: _node, ...props }: ComponentProps<"h4"> & NodeProp) {
  return <h4 className={cn("mt-5 mb-2 text-ui-base leading-snug font-semibold", className)} {...props} />;
}

export function MarkdownH5({ className, node: _node, ...props }: ComponentProps<"h5"> & NodeProp) {
  return <h5 className={cn("mt-5 mb-2 text-ui-base leading-snug font-medium", className)} {...props} />;
}

export function MarkdownH6({ className, node: _node, ...props }: ComponentProps<"h6"> & NodeProp) {
  return <h6 className={cn("mt-5 mb-2 text-ui-base leading-snug font-normal", className)} {...props} />;
}

export function MarkdownUnorderedList({
  className,
  node: _node,
  ...props
}: ComponentProps<"ul"> & NodeProp) {
  return (
    <ul
      className={cn(
        "my-3 list-outside list-disc space-y-1 pl-5 marker:text-[var(--color-foreground-subtlest)]",
        "[&_ul]:my-1.5 [&_ol]:my-1.5",
        className,
      )}
      data-streamdown="unordered-list"
      {...props}
    />
  );
}

export function MarkdownOrderedList({
  className,
  node: _node,
  ...props
}: ComponentProps<"ol"> & NodeProp) {
  return (
    <ol
      className={cn(
        // 编号到两位/三位时 list-outside 会把 marker 推到父容器外侧，
        // 消息列 overflow-hidden 会截断；照 ZCode 用 list-inside + pl-0。
        "my-3 list-inside list-decimal space-y-1 pl-0 marker:text-[var(--color-foreground-subtlest)]",
        "[&_ul]:my-1.5 [&_ol]:my-1.5",
        className,
      )}
      data-streamdown="ordered-list"
      {...props}
    />
  );
}

export function MarkdownListItem({
  className,
  node: _node,
  ...props
}: ComponentProps<"li"> & NodeProp) {
  return (
    <li
      className={cn("pl-1 [&>p]:my-0 [&>p]:inline", className)}
      data-streamdown="list-item"
      {...props}
    />
  );
}

export function MarkdownBlockquote({
  className,
  node: _node,
  ...props
}: ComponentProps<"blockquote"> & NodeProp) {
  return (
    <blockquote
      className={cn(
        "my-3 rounded-r-lg border-l-2 border-border-hover bg-surface px-3 py-2 text-foreground-subtle [overflow-wrap:anywhere]",
        "[&_p]:my-0 [&_p+p]:mt-2",
        className,
      )}
      data-markdown-blockquote=""
      {...props}
    />
  );
}

export function MarkdownStrong({
  className,
  node: _node,
  ...props
}: ComponentProps<"strong"> & NodeProp) {
  return <strong className={cn("font-medium", className)} {...props} />;
}

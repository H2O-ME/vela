import type { ReactNode } from "react";
import { findTextMatchRanges } from "./commandCenterSearch.js";

/**
 * 搜索命中高亮（照 ZCode `quickpick/HighlightedMatchText.tsx`）。
 *
 * 命中区间计算在纯函数层 `commandCenterSearch.findTextMatchRanges`
 * （多 token AND + 重叠合并，可单测），这里只负责把区间渲染成 `<mark>`。
 *
 * Vela 没有 ZCode 的浅色 `--color-accent`（Vela 的 accent 是蓝色前景），
 * 底色改用 `--color-accent-surface`。
 */
export function HighlightedMatchText({
  text,
  query,
}: {
  text: string;
  query: string;
}) {
  const ranges = findTextMatchRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;

  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (cursor < range.start) {
      parts.push(
        <span key={`plain-${index}`}>{text.slice(cursor, range.start)}</span>,
      );
    }
    parts.push(
      <mark
        key={`match-${index}`}
        className="rounded-sm bg-[var(--color-accent-surface)] font-semibold text-[var(--color-foreground)]"
      >
        {text.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  });
  if (cursor < text.length) {
    parts.push(<span key="plain-end">{text.slice(cursor)}</span>);
  }
  return <>{parts}</>;
}

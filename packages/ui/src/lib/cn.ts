import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * cn()：类名合并。
 *
 * 扩展 tailwind-merge 让 text-ui-* 归入 font-size 组，
 * 否则 `text-ui-base text-foreground-muted` 会被误判为两个 font-size 冲突而丢掉前者。
 * 这是引入自定义字号刻度后必须同步做的一步，ZCode 也踩过同一个坑。
 */
const merge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [
        "text-ui-xl",
        "text-ui-lg",
        "text-ui-base",
        "text-ui-caption",
        "text-ui-sm",
        "text-ui-xs",
        "text-ui-welcome",
        "text-ui-settings-title",
        "text-ui-settings-title-lg",
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}

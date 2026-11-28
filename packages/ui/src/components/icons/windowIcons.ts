import { createLucideIcon } from "lucide-react";

/**
 * 窗口控制图标。
 *
 * 参数直接照 ZCode `components/icons/windowIcons.ts`：最大化是 14×14 的
 * 圆角方框，还原是两个前后错开的窗口。Lucide 自带的 Square / Copy 线框
 * 比 ZCode 的图形更大，和最小化、关闭放在一组时中间会显得突兀。
 */
export const WindowMaximizeIcon = createLucideIcon("WindowMaximize", [
  [
    "path",
    {
      d: "M17.4444 5H6.55556C5.69645 5 5 5.69645 5 6.55556V17.4444C5 18.3036 5.69645 19 6.55556 19H17.4444C18.3036 19 19 18.3036 19 17.4444V6.55556C19 5.69645 18.3036 5 17.4444 5Z",
      key: "frame",
    },
  ],
]);

export const WindowRestoreIcon = createLucideIcon("WindowRestore", [
  ["path", { d: "M9 5H13C16.3137 5 19 7.68629 19 11V15", key: "back" }],
  ["rect", { x: "5", y: "9", width: "10", height: "10", rx: "2", key: "front" }],
]);

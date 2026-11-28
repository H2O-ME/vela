import { useEffect, useState } from "react";

/**
 * 退出动画期间的挂载保持。
 *
 * tw-animate-css 的 `animate-out` 只有在元素仍挂载时才能播放；React 的条件渲染
 * 会在 `open` 变 false 的同一帧卸载节点，退出动画永远看不到。ZCode 的 Radix
 * 原语内部用 Presence 处理这件事，Vela 没有 Radix，这里实现同样的语义：
 * 关闭后先保留 `mounted`，等 `durationMs` 到再真正卸载。
 *
 * 只给短暂浮层用（菜单 100ms、对话框 150ms）。常驻页面不要用它：
 * 页面切换应当是即时的，延迟卸载只会让旧界面多挡一帧输入。
 */
export function usePresence(
  open: boolean,
  durationMs = 100,
): { mounted: boolean; exiting: boolean } {
  const [mounted, setMounted] = useState(open);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setExiting(false);
      return;
    }
    if (!mounted) return;

    setExiting(true);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setExiting(false);
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [durationMs, mounted, open]);

  return { mounted, exiting };
}

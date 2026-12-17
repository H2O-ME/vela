// composer parity：Esc → stop 的忽略判定（照 ZCode `v4/composer/escapeStop.ts`，
// 纯函数，无宿主依赖）。
export function shouldIgnoreEscapeForStopGeneration(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) {
    return true;
  }

  const path = event.composedPath();
  return path.some((target) => {
    if (!target || typeof target !== "object") {
      return false;
    }

    const maybeElement = target as {
      dataset?: { slot?: string };
      getAttribute?: (name: string) => string | null;
    };
    return (
      // Cmd/Ctrl+P 文件选择弹窗用 Escape 关闭时，同一事件会继续冒泡到窗口；
      // 识别 Dialog 事件路径并跳过停止任务，避免「关闭弹窗」误停生成。
      maybeElement.dataset?.slot === "dialog-content" ||
      maybeElement.getAttribute?.("role") === "dialog" ||
      // Vela 偏离：ZCode 的浮层走 Radix（role=dialog 已覆盖）；Vela 的菜单
      // 是自绘 role=menu，必须一并忽略，否则「Esc 关菜单」会误停运行中的会话。
      maybeElement.getAttribute?.("role") === "menu"
    );
  });
}

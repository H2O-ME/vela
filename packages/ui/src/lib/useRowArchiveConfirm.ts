import { useCallback, useEffect, useState } from "react";

/**
 * 侧栏任务行的行内归档「两击确认」状态机（ZCode `TaskList.pendingArchiveTaskId`
 * + `TaskListItem` 的取消出口）。
 *
 * 为什么单独抽出来：这是纯交互状态，和会话数据无关；放在 `ProjectSidebar`
 * 里会把那个文件推过 600 行上限，也让「什么时候取消」的规则散落在渲染代码中间。
 *
 * 取消规则照 ZCode：
 * - Escape 无条件取消（capture 阶段，避免被行内按键处理吞掉）；
 * - 指针按在动作区之外取消——用 `[data-task-row-actions]` 边界判断，
 *   **不用鼠标离开行**：ZCode 也不在 mouseleave 里清，否则用户移一下鼠标
 *   确认态就丢了；
 * - 滚动、视图切换、重新渲染都不取消，只有上面两条出口和提交。
 */
export function useRowArchiveConfirm({
  onSubmit,
}: {
  onSubmit(sessionId: string): void | Promise<void>;
}): {
  confirmingId: string | null;
  /** 首击进确认态，同 id 再击提交。 */
  requestConfirm(sessionId: string): void;
  cancel(): void;
} {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const cancel = useCallback(() => setConfirmingId(null), []);

  const requestConfirm = useCallback(
    (sessionId: string) => {
      setConfirmingId((current) => {
        if (current !== sessionId) return sessionId;
        void onSubmit(sessionId);
        return null;
      });
    },
    [onSubmit],
  );

  useEffect(() => {
    if (confirmingId === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmingId(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("[data-task-row-actions]")
      ) {
        return;
      }
      setConfirmingId(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [confirmingId]);

  return { confirmingId, requestConfirm, cancel };
}

import { useRef, useState } from "react";
import {
  MAX_SIDEBAR_WIDTH_RATIO,
  MIN_SIDEBAR_WIDTH_PX,
  normalizeSidebarWidth,
  readSidebarCollapsed,
  readSidebarWidthPx,
  writeSidebarCollapsed,
  writeSidebarWidthPx,
} from "../lib/sidebarPreferences.js";

/**
 * 侧栏宽度 / 折叠 / 拖拽状态（从 Workbench 抽出：那里触到 600 行上限）。
 *
 * 状态所有权仍只有这一处：
 * - 宽度拖动期间不写盘，抬手才落 `localStorage`（拖动每帧写盘会卡）；
 * - 折叠状态切换立即写盘（ZCode 的 toggleSidebar 同语义）；
 * - 上限按视口 50% 夹取（与 ZCode 的 CSS 变量 split 一致）。
 */
export function useSidebarResize() {
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidthPx);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const sidebarDragRef = useRef<{ startX: number; startWidth: number } | null>(
    null,
  );

  function toggleSidebar(): void {
    setSidebarCollapsed((collapsed) => {
      const next = !collapsed;
      writeSidebarCollapsed(next);
      return next;
    });
  }

  function startSidebarResize(event: React.PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    sidebarDragRef.current = {
      startX: event.clientX,
      startWidth: sidebarWidth,
    };
    setSidebarResizing(true);
  }

  function moveSidebarResize(event: React.PointerEvent<HTMLDivElement>): void {
    const drag = sidebarDragRef.current;
    if (!drag) return;
    const maxWidth = Math.max(
      MIN_SIDEBAR_WIDTH_PX,
      window.innerWidth * MAX_SIDEBAR_WIDTH_RATIO,
    );
    const next = normalizeSidebarWidth(
      Math.min(maxWidth, drag.startWidth + event.clientX - drag.startX),
    );
    setSidebarWidth(next);
  }

  function endSidebarResize(event: React.PointerEvent<HTMLDivElement>): void {
    if (!sidebarDragRef.current) return;
    sidebarDragRef.current = null;
    setSidebarResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    writeSidebarWidthPx(sidebarWidth);
  }

  return {
    sidebarWidth,
    sidebarCollapsed,
    sidebarResizing,
    toggleSidebar,
    startSidebarResize,
    moveSidebarResize,
    endSidebarResize,
  };
}

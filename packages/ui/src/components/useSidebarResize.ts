import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  MAX_SIDEBAR_WIDTH_RATIO,
  MIN_SIDEBAR_WIDTH_PX,
  normalizeSidebarWidth,
  readSidebarCollapsed,
  readSidebarWidthPx,
  writeSidebarCollapsed,
  writeSidebarWidthPx,
} from "../lib/sidebarPreferences.js";

const PANEL_WIDTH = "--workspace-sidebar-panel-width";

function maxWidth() {
  return Math.max(MIN_SIDEBAR_WIDTH_PX, Math.floor(window.innerWidth * MAX_SIDEBAR_WIDTH_RATIO));
}

function clampWidth(value: number) {
  return Math.min(maxWidth(), normalizeSidebarWidth(value));
}

/** 同 ZCode WorkspaceShellLayout，窗口缩放交给 CSS，拖动结束才提交侧栏宽度。 */
export function useSidebarResize() {
  const [sidebarWidth, setWidth] = useState(readSidebarWidthPx);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const sidebarPanelRef = useRef<HTMLDivElement>(null);
  const sidebarHandleRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number; width: number } | null>(null);

  useEffect(() => {
    if (sidebarCollapsed) return;
    function syncHandle() {
      const handle = sidebarHandleRef.current;
      if (!handle) return;
      const maximum = maxWidth();
      handle.setAttribute("aria-valuemax", String(maximum));
      handle.setAttribute("aria-valuenow", String(Math.min(dragRef.current?.width ?? sidebarWidth, maximum)));
    }
    syncHandle();
    window.addEventListener("resize", syncHandle);
    return () => window.removeEventListener("resize", syncHandle);
  }, [sidebarWidth, sidebarCollapsed]);

  function toggleSidebar(): void {
    setSidebarCollapsed(!sidebarCollapsed);
    writeSidebarCollapsed(!sidebarCollapsed);
  }

  function commitWidth(value: number): void {
    const width = clampWidth(value);
    setWidth(width);
    writeSidebarWidthPx(width);
  }

  function resizeSidebarByKey(event: KeyboardEvent<HTMLDivElement>): void {
    if (dragRef.current || event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? 32 : 8;
    const current = clampWidth(sidebarWidth);
    let width: number;
    switch (event.key) {
      case "ArrowLeft": width = current - step; break;
      case "ArrowRight": width = current + step; break;
      case "Home": width = MIN_SIDEBAR_WIDTH_PX; break;
      case "End": width = maxWidth(); break;
      default: return;
    }
    event.preventDefault();
    commitWidth(width);
  }

  function startSidebarResize(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || dragRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startWidth = clampWidth(sidebarWidth);
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth, width: startWidth };
    setSidebarResizing(true);
  }

  function moveSidebarResize(event: PointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    const width = clampWidth(drag.startWidth + event.clientX - drag.startX);
    if (drag.width === width) return;
    drag.width = width;
    sidebarPanelRef.current?.style.setProperty(PANEL_WIDTH, `${width}px`);
    event.currentTarget.setAttribute("aria-valuenow", String(width));
  }

  function endSidebarResize(event: PointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    sidebarPanelRef.current?.style.removeProperty(PANEL_WIDTH);
    setSidebarResizing(false);
    const commit = event.type === "pointerup";
    const width = clampWidth(commit ? drag.startWidth + event.clientX - drag.startX : sidebarWidth);
    event.currentTarget.setAttribute("aria-valuenow", String(width));
    if (commit) commitWidth(width);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  return {
    sidebarPanelRef,
    sidebarHandleRef,
    sidebarWidth,
    sidebarMinWidth: MIN_SIDEBAR_WIDTH_PX,
    sidebarCollapsed,
    sidebarResizing,
    toggleSidebar,
    resizeSidebarByKey,
    startSidebarResize,
    moveSidebarResize,
    endSidebarResize,
  };
}

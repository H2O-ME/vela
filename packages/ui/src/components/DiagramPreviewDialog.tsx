import { ChevronDown, CircleMinus, CirclePlus, X } from "lucide-react";
import type {
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
} from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import {
  fitDiagramToViewport,
  panDiagram,
  zoomDiagramAtPoint,
  type DiagramPoint,
  type DiagramViewportBounds,
  type DiagramViewportTransform,
} from "../lib/diagramViewport.js";
import { Button } from "./ui/button.js";
import { DialogShell } from "./ui/prompt-dialog.js";
import { MenuItem, MenuPopover, MenuSeparator } from "./ui/menu-popover.js";

/**
 * 图表预览弹窗（照 ZCode `diagram-preview-dialog.tsx` 移植）。
 *
 * 缩放/平移/适应窗口的坐标换算在 `lib/diagramViewport.ts`（纯函数）；
 * 这里只负责事件采集：拖拽平移、双指捏合、Ctrl+滚轮以光标为锚缩放、
 * 普通滚轮平移、键盘 +/-、百分比档位菜单（50% / 100% / 200%）与
 * 适应窗口 / 重置。打开时按可见图形的 bbox fit 一次，窗口 resize 重算。
 *
 * 偏离 ZCode：Radix Dialog/DropdownMenu 用仓内 DialogShell/MenuPopover
 * 等价实现；没有 ControlHintTooltip，按钮用 title；省略了 ZCode 打开时的
 * 布局测量 info 日志（诊断噪音，不进生产）。
 */

type PinchGestureState = {
  center: DiagramPoint;
  distance: number;
  transform: DiagramViewportTransform;
};

const defaultTransform: DiagramViewportTransform = {
  scale: 1,
  translateX: 0,
  translateY: 0,
};

const zoomScaleOptions = [0.5, 1, 2] as const;

/** 参与 bbox 合并的可见图形元素（ZCode 同名单）。 */
const svgGraphicSelector = [
  "circle",
  "ellipse",
  "foreignObject",
  "g",
  "image",
  "line",
  "path",
  "polygon",
  "polyline",
  "rect",
  "text",
  "use",
].join(",");
/** bbox 合并要跳过的非可见祖先（defs/clipPath/marker 等不占视觉空间）。 */
const nonVisibleSvgAncestorSelector = [
  "clipPath",
  "defs",
  "linearGradient",
  "marker",
  "mask",
  "metadata",
  "pattern",
  "radialGradient",
  "script",
  "style",
  "symbol",
  "title",
].join(",");

function getPointerCenter(points: PointerEvent[]): DiagramPoint {
  const [first, second] = points;
  if (!first || !second) {
    return { x: first?.clientX ?? 0, y: first?.clientY ?? 0 };
  }

  return {
    x: (first.clientX + second.clientX) / 2,
    y: (first.clientY + second.clientY) / 2,
  };
}

function getPointerDistance(points: PointerEvent[]): number {
  const [first, second] = points;
  if (!first || !second) {
    return 0;
  }

  return Math.hypot(
    first.clientX - second.clientX,
    first.clientY - second.clientY,
  );
}

function readRootSvgBounds(svgElement: SVGSVGElement): DiagramViewportBounds {
  const viewBox = svgElement.viewBox.baseVal;
  if (viewBox.width > 0 && viewBox.height > 0) {
    return {
      height: viewBox.height,
      width: viewBox.width,
      x: viewBox.x,
      y: viewBox.y,
    };
  }

  const width = svgElement.width.baseVal.value;
  const height = svgElement.height.baseVal.value;
  if (width > 0 && height > 0) {
    return { height, width };
  }

  return {
    height: svgElement.clientHeight,
    width: svgElement.clientWidth,
  };
}

/**
 * Mermaid 输出的 SVG 常见为 width="100%" + max-width=viewBox 宽度。
 * transform 作用在父级 content 上；父级若仍是 300px 级别的收缩宽度，
 * fit 计算和 CSS transform 就不在同一个坐标系——父级与 SVG 都要对齐到 viewBox。
 */
function applyPreviewSvgLayout(
  contentElement: HTMLDivElement,
  svgElement: SVGSVGElement,
): DiagramViewportBounds {
  const rootBounds = readRootSvgBounds(svgElement);
  if (rootBounds.width > 0 && rootBounds.height > 0) {
    contentElement.style.width = `${rootBounds.width}px`;
    contentElement.style.height = `${rootBounds.height}px`;
    svgElement.style.width = "100%";
    svgElement.style.height = "100%";
    svgElement.style.maxWidth = "none";
  }

  return rootBounds;
}

function isTransparentPaint(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized.length === 0 ||
    normalized === "none" ||
    normalized === "transparent" ||
    normalized === "rgba(0, 0, 0, 0)"
  );
}

function mergeBounds(
  current: DiagramViewportBounds | null,
  box: Pick<DOMRect, "height" | "width" | "x" | "y">,
): DiagramViewportBounds {
  if (!current) {
    return {
      height: box.height,
      width: box.width,
      x: box.x,
      y: box.y,
    };
  }

  const minX = Math.min(current.x ?? 0, box.x);
  const minY = Math.min(current.y ?? 0, box.y);
  const maxX = Math.max((current.x ?? 0) + current.width, box.x + box.width);
  const maxY = Math.max((current.y ?? 0) + current.height, box.y + box.height);

  return {
    height: maxY - minY,
    width: maxX - minX,
    x: minX,
    y: minY,
  };
}

function isCanvasBackgroundElement(
  element: SVGGraphicsElement,
  box: DOMRect,
  rootBounds: DiagramViewportBounds,
): boolean {
  if (
    element.tagName.toLowerCase() !== "rect" ||
    rootBounds.width <= 0 ||
    rootBounds.height <= 0
  ) {
    return false;
  }

  const style = getComputedStyle(element);
  const className =
    typeof element.className === "object" && "baseVal" in element.className
      ? element.className.baseVal
      : String(element.className ?? "");
  const coversRoot =
    Math.abs(box.x - (rootBounds.x ?? 0)) <= 1 &&
    Math.abs(box.y - (rootBounds.y ?? 0)) <= 1 &&
    box.width >= rootBounds.width * 0.95 &&
    box.height >= rootBounds.height * 0.95;

  return (
    coversRoot &&
    (isTransparentPaint(style.stroke) || className.includes("background"))
  );
}

/** 可见图形的 bbox 并集；全空时回退根 bbox，再回退 viewBox / 声明尺寸。 */
function resolveSvgBounds(
  svgElement: SVGSVGElement | null,
): DiagramViewportBounds {
  if (!svgElement) {
    return { height: 0, width: 0 };
  }

  const rootBounds = readRootSvgBounds(svgElement);
  let visibleBounds: DiagramViewportBounds | null = null;

  for (const element of svgElement.querySelectorAll(svgGraphicSelector)) {
    if (!(element instanceof SVGGraphicsElement)) {
      continue;
    }
    if (element.closest(nonVisibleSvgAncestorSelector)) {
      continue;
    }

    const style = getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity) === 0
    ) {
      continue;
    }

    try {
      const box = element.getBBox();
      if (
        box.width <= 0 ||
        box.height <= 0 ||
        isCanvasBackgroundElement(element, box, rootBounds)
      ) {
        continue;
      }
      visibleBounds = mergeBounds(visibleBounds, box);
    } catch {
      // 某些 SVG 元素未完成布局时不能读取 bbox；继续用其余可见图形求 union。
    }
  }

  if (visibleBounds && visibleBounds.width > 0 && visibleBounds.height > 0) {
    return visibleBounds;
  }

  try {
    const box = svgElement.getBBox();
    if (box.width > 0 && box.height > 0) {
      return {
        height: box.height,
        width: box.width,
        x: box.x,
        y: box.y,
      };
    }
  } catch {
    // 根 bbox 不可用时回退到 viewBox / 声明尺寸。
  }

  return rootBounds;
}

function getViewportPoint(
  container: HTMLDivElement,
  clientX: number,
  clientY: number,
): DiagramPoint {
  const rect = container.getBoundingClientRect();
  return {
    x: clientX - rect.left,
    y: clientY - rect.top,
  };
}

export function DiagramPreviewDialog({
  open,
  onOpenChange,
  svg,
  title,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  svg: string;
  title: string;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const zoomMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const activePointersRef = useRef(new Map<number, PointerEvent>());
  const dragOriginRef = useRef<{
    point: DiagramPoint;
    transform: DiagramViewportTransform;
  } | null>(null);
  const pinchGestureRef = useRef<PinchGestureState | null>(null);
  const [transform, setTransform] =
    useState<DiagramViewportTransform>(defaultTransform);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);

  const fitToViewport = useCallback(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    const svgElement = content?.querySelector("svg");
    if (!viewport || !content || !(svgElement instanceof SVGSVGElement)) {
      setTransform(defaultTransform);
      return;
    }

    const rootBounds = applyPreviewSvgLayout(content, svgElement);
    const diagramBounds = resolveSvgBounds(svgElement);
    const viewportRect = viewport.getBoundingClientRect();
    setTransform(
      fitDiagramToViewport({
        diagramHeight: diagramBounds.height,
        diagramWidth: diagramBounds.width,
        diagramX: (diagramBounds.x ?? 0) - (rootBounds.x ?? 0),
        diagramY: (diagramBounds.y ?? 0) - (rootBounds.y ?? 0),
        viewportHeight: viewportRect.height,
        viewportWidth: viewportRect.width,
      }),
    );
  }, []);

  const zoomBy = useCallback((factor: number) => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    const rect = viewport.getBoundingClientRect();
    const center = { x: rect.width / 2, y: rect.height / 2 };
    setTransform((current) =>
      zoomDiagramAtPoint(current, center, current.scale * factor),
    );
  }, []);

  const zoomToScale = useCallback((scale: number) => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    const rect = viewport.getBoundingClientRect();
    const center = { x: rect.width / 2, y: rect.height / 2 };
    setTransform((current) => zoomDiagramAtPoint(current, center, scale));
  }, []);

  const reset = useCallback(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    const svgElement = content?.querySelector("svg");
    if (!viewport || !content || !(svgElement instanceof SVGSVGElement)) {
      setTransform(defaultTransform);
      return;
    }

    const rootBounds = applyPreviewSvgLayout(content, svgElement);
    const diagramBounds = resolveSvgBounds(svgElement);
    const viewportRect = viewport.getBoundingClientRect();
    setTransform({
      scale: 1,
      translateX:
        (viewportRect.width - diagramBounds.width) / 2 -
        ((diagramBounds.x ?? 0) - (rootBounds.x ?? 0)),
      translateY:
        (viewportRect.height - diagramBounds.height) / 2 -
        ((diagramBounds.y ?? 0) - (rootBounds.y ?? 0)),
    });
  }, []);

  // 打开（或换图）时 fit 一次；窗口 resize 时重算。
  useEffect(() => {
    if (!open) {
      activePointersRef.current.clear();
      dragOriginRef.current = null;
      pinchGestureRef.current = null;
      return;
    }

    const frame = window.requestAnimationFrame(fitToViewport);
    return () => window.cancelAnimationFrame(frame);
  }, [fitToViewport, open, svg]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const handleResize = () => fitToViewport();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [fitToViewport, open]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomBy(1.18);
        return;
      }

      if (event.key === "-") {
        event.preventDefault();
        zoomBy(0.85);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, zoomBy]);

  const handleWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    if (event.ctrlKey) {
      const point = getViewportPoint(viewport, event.clientX, event.clientY);
      const factor = Math.exp(-event.deltaY * 0.01);
      setTransform((current) =>
        zoomDiagramAtPoint(current, point, current.scale * factor),
      );
      return;
    }

    setTransform((current) =>
      panDiagram(current, { x: -event.deltaX, y: -event.deltaY }),
    );
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const viewport = viewportRef.current;
      if (!viewport) {
        return;
      }

      event.currentTarget.setPointerCapture(event.pointerId);
      activePointersRef.current.set(event.pointerId, event.nativeEvent);
      const activePointers = Array.from(activePointersRef.current.values());

      if (activePointers.length >= 2) {
        pinchGestureRef.current = {
          center: getPointerCenter(activePointers),
          distance: getPointerDistance(activePointers),
          transform,
        };
        dragOriginRef.current = null;
        return;
      }

      const point = getViewportPoint(viewport, event.clientX, event.clientY);
      dragOriginRef.current = { point, transform };
    },
    [transform],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const viewport = viewportRef.current;
      if (!viewport || !activePointersRef.current.has(event.pointerId)) {
        return;
      }

      activePointersRef.current.set(event.pointerId, event.nativeEvent);
      const activePointers = Array.from(activePointersRef.current.values());

      if (activePointers.length >= 2 && pinchGestureRef.current) {
        const nextCenter = getPointerCenter(activePointers);
        const nextDistance = getPointerDistance(activePointers);
        const gesture = pinchGestureRef.current;
        const viewportCenter = getViewportPoint(
          viewport,
          nextCenter.x,
          nextCenter.y,
        );
        const panDelta = {
          x: nextCenter.x - gesture.center.x,
          y: nextCenter.y - gesture.center.y,
        };
        const nextScale =
          gesture.transform.scale *
          (gesture.distance > 0 ? nextDistance / gesture.distance : 1);
        const zoomed = zoomDiagramAtPoint(
          gesture.transform,
          viewportCenter,
          nextScale,
        );
        setTransform(panDiagram(zoomed, panDelta));
        return;
      }

      if (dragOriginRef.current) {
        const point = getViewportPoint(viewport, event.clientX, event.clientY);
        setTransform(
          panDiagram(dragOriginRef.current.transform, {
            x: point.x - dragOriginRef.current.point.x,
            y: point.y - dragOriginRef.current.point.y,
          }),
        );
      }
    },
    [],
  );

  const handlePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      activePointersRef.current.delete(event.pointerId);
      dragOriginRef.current = null;
      pinchGestureRef.current = null;
    },
    [],
  );

  const transformStyle = useMemo(
    () => ({
      transform: `translate(${transform.translateX}px, ${transform.translateY}px) scale(${transform.scale})`,
    }),
    [transform],
  );

  const zoomPercent = Math.round(transform.scale * 100);

  return (
    <DialogShell
      open={open}
      onCancel={() => onOpenChange(false)}
      labelledBy="vela-diagram-preview-title"
      className="flex h-[100dvh] w-full max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:h-[86vh] sm:w-[90vw] sm:rounded-2xl sm:border sm:border-[var(--color-border)]"
    >
      <h2 id="vela-diagram-preview-title" className="sr-only">
        {title}
      </h2>
      <p className="sr-only">{t("codeBlock.mermaid.previewDescription")}</p>
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] px-3">
        <div className="min-w-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
          {title}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <PreviewButton
            label={t("codeBlock.mermaid.zoomOut")}
            onClick={() => zoomBy(0.85)}
          >
            <CircleMinus className="size-3.5" />
          </PreviewButton>
          <span ref={zoomMenuButtonRef} className="flex shrink-0 items-center">
            <Button
              aria-label={t("codeBlock.mermaid.zoomLevel")}
              aria-haspopup="menu"
              aria-expanded={zoomMenuOpen}
              className="min-w-14 gap-1 px-1.5 font-mono text-[var(--color-foreground-subtle)]"
              size="sm"
              variant="ghost"
              onClick={() => setZoomMenuOpen((open) => !open)}
            >
              <span>{zoomPercent}%</span>
              <ChevronDown className="size-3 text-[var(--color-foreground-subtlest)]" />
            </Button>
          </span>
          <MenuPopover
            open={zoomMenuOpen}
            onClose={() => setZoomMenuOpen(false)}
            anchorRef={zoomMenuButtonRef}
            side="bottom"
            align="start"
            className="min-w-36"
          >
            {zoomScaleOptions.map((scale) => {
              const percent = Math.round(scale * 100);
              return (
                <MenuItem
                  key={percent}
                  onSelect={() => {
                    setZoomMenuOpen(false);
                    zoomToScale(scale);
                  }}
                >
                  {t("codeBlock.mermaid.zoomToPercent", {
                    percent: String(percent),
                  })}
                </MenuItem>
              );
            })}
            <MenuSeparator />
            <MenuItem
              onSelect={() => {
                setZoomMenuOpen(false);
                fitToViewport();
              }}
            >
              {t("codeBlock.mermaid.zoomToFit")}
            </MenuItem>
            <MenuItem
              onSelect={() => {
                setZoomMenuOpen(false);
                reset();
              }}
            >
              {t("codeBlock.mermaid.resetZoom")}
            </MenuItem>
          </MenuPopover>
          <PreviewButton
            label={t("codeBlock.mermaid.zoomIn")}
            onClick={() => zoomBy(1.18)}
          >
            <CirclePlus className="size-3.5" />
          </PreviewButton>
          <PreviewButton
            label={t("codeBlock.mermaid.close")}
            onClick={() => onOpenChange(false)}
          >
            <X className="size-3.5" />
          </PreviewButton>
        </div>
      </div>
      <div
        ref={viewportRef}
        className={cn(
          "relative min-h-0 flex-1 touch-none overflow-hidden bg-[var(--color-panel)]",
          "cursor-grab active:cursor-grabbing",
        )}
        onPointerCancel={handlePointerEnd}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onWheel={handleWheel}
      >
        <div
          ref={contentRef}
          aria-label={title}
          className="absolute top-0 left-0 origin-top-left select-none [&_svg]:block [&_svg]:h-auto [&_svg]:max-w-none"
          dangerouslySetInnerHTML={{ __html: svg }}
          role="img"
          style={transformStyle}
        />
      </div>
    </DialogShell>
  );
}

function PreviewButton({
  children,
  label,
  onClick,
}: {
  children: React.ReactNode;
  label: string;
  onClick(): void;
}) {
  return (
    <Button
      aria-label={label}
      title={label}
      onClick={onClick}
      size="icon"
      variant="ghost"
    >
      {children}
    </Button>
  );
}

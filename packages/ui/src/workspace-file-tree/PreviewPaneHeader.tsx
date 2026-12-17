import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, ExternalLink, X } from "lucide-react";
import { Button } from "../components/ui/button.js";
import { cn } from "../lib/cn.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "../lib/fileDisplay.js";
import { t } from "../i18n/messages.js";

export function PreviewPaneHeader({
  relativePath,
  workspaceName,
  embedded,
  onOpenExternal,
  onClose,
}: {
  relativePath: string;
  workspaceName?: string;
  embedded: boolean;
  onOpenExternal?(): void;
  onClose?(): void;
}) {
  const path = relativePath.split("/").filter(Boolean);
  const fileName = path.pop() ?? relativePath;
  if (workspaceName) path.unshift(workspaceName);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;
    // 长路径优先显示末尾；用户已滚到上级目录时，拖动分隔条不抢回滚动位置。
    let followEnd = true;
    const trackPosition = () => {
      followEnd = viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 1;
    };
    const measure = () => {
      if (!viewport.clientWidth) return;
      setOverflow(viewport.scrollWidth > viewport.clientWidth);
      if (followEnd) viewport.scrollLeft = viewport.scrollWidth;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(content);
    viewport.addEventListener("scroll", trackPosition);
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", trackPosition);
    };
  }, [relativePath, workspaceName]);

  return (
    <div className={cn(
      "flex min-w-0 items-center gap-1 pr-1",
      embedded ? "flex-1" : "h-10 shrink-0 border-b border-border bg-background",
    )}>
      <div
        ref={viewportRef}
        title={relativePath}
        role="group"
        aria-label={relativePath}
        tabIndex={overflow ? 0 : undefined}
        className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain rounded-lg py-1 [scrollbar-width:none] focus-visible:-outline-offset-2"
      >
        <div ref={contentRef} className="flex w-max items-center gap-1 whitespace-nowrap px-2 text-ui-caption text-[var(--color-foreground-subtle)] select-text">
          {path.map((segment, index) => (
            <Fragment key={`${index}:${segment}`}>
              <span>{segment}</span>
              <ChevronRight aria-hidden="true" className="size-3 text-[var(--color-foreground-subtlest)]" />
            </Fragment>
          ))}
          <span className="inline-flex items-center gap-1 text-ui-base font-medium text-[var(--color-foreground)]">
            <FileDisplayIcon src={resolveFileDisplayDescriptor(relativePath).fileIconSrc} size={16} />
            {fileName}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onOpenExternal && (
          <Button
            variant="ghost"
            size="icon-md"
            title={t("chat.changeSummary.openInEditor")}
            aria-label={t("chat.changeSummary.openInEditor")}
            onClick={onOpenExternal}
          >
            <ExternalLink className="size-4" strokeWidth={1.8} />
          </Button>
        )}
        {onClose && (
          <Button
            variant="ghost"
            size="icon-md"
            title={t("fileManager.closePreview")}
            aria-label={t("fileManager.closePreview")}
            onClick={onClose}
          >
            <X className="size-4" strokeWidth={1.8} />
          </Button>
        )}
      </div>
    </div>
  );
}

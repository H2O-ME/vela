import { X } from "lucide-react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { Button } from "./ui/button.js";
import { TerminalPane } from "./TerminalPane.js";

/**
 * 终端面板（从 Workbench 拆出，行数上限）。
 *
 * 照 ZCode `Terminal.tsx`：面板内是 p-3 pb-2 的 section，标题行
 * 「Terminal + shell 标签」左对齐、关闭钮 ghost 收尾；没有 header 分隔线，
 * 终端区与标题行之间 gap-2。收起只是隐藏，不卸载：PTY 与滚动缓冲都保留。
 */
export function WorkspaceTerminalPanel({
  projectRootPath,
  projectName,
  open,
  onClose,
}: {
  projectRootPath: string;
  projectName: string;
  open: boolean;
  onClose(): void;
}) {
  return (
    <section
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none",
        !open && "hidden",
      )}
    >
      <div className="flex h-full min-h-0 flex-col gap-2 overflow-hidden p-3 pb-2">
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex min-w-0 shrink-0 items-center gap-2">
            <div className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
              Terminal
            </div>
            <div className="shrink-0 text-ui-base text-[var(--color-foreground-subtle)]">
              {projectName}
            </div>
          </div>
          <div className="min-w-0 flex-1" />
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("workspace.closeTerminal")}
            title={t("workspace.closeTerminal")}
            onClick={onClose}
          >
            <X className="size-4" strokeWidth={2} />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <TerminalPane rootPath={projectRootPath} />
        </div>
      </div>
    </section>
  );
}

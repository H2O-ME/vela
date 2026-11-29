import { X } from "lucide-react";
import { cn } from "../lib/cn.js";
import { Button } from "../components/ui/button.js";
import type { TerminalSessionDescriptor } from "./terminalPanelState.js";

/**
 * 终端 tab（照 ZCode `terminal/TerminalTabTrigger.tsx` 逐字移植）。
 *
 * ZCode 用 Radix TabsTrigger asChild；Vela 没有 Radix Tabs，
 * 用 button + data-active 表达同一组类与状态。
 */
export function TerminalTabTrigger({
  session,
  title,
  closeLabel,
  isActive,
  onActivate,
  onClose,
}: {
  session: TerminalSessionDescriptor;
  title: string;
  closeLabel: string;
  isActive: boolean;
  onActivate: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={isActive}
      data-active={isActive ? "" : undefined}
      data-state={isActive ? "active" : "inactive"}
      title={title}
      onClick={() => onActivate(session.id)}
      className={cn(
        "group relative inline-flex !h-7 w-auto max-w-36 min-w-0 flex-none shrink-0 cursor-default items-center justify-start gap-1 overflow-hidden whitespace-nowrap rounded-lg border !border-transparent !bg-transparent pl-2 pr-1 text-ui-base font-medium text-[var(--color-foreground-subtle)] transition-all",
        "hover:text-[var(--color-foreground)]",
        !isActive && "hover:!bg-[var(--color-hover)]",
        "focus-visible:outline-1 focus-visible:outline-[var(--color-ring)]",
        "data-active:!bg-[var(--color-selected)] data-active:text-[var(--color-foreground)]",
      )}
    >
      <span
        data-terminal-tab-content=""
        className="flex min-w-0 flex-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_calc(100%-0.5rem),transparent)]"
      >
        <span className="shrink-0 whitespace-nowrap">{title}</span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={closeLabel}
        className={cn(
          "shrink-0 rounded-md",
          !isActive &&
            "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100",
        )}
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onClose(session.id);
        }}
      >
        <X className="size-3" />
      </Button>
    </button>
  );
}

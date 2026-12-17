import { ChevronDown } from "lucide-react";
import { cn } from "../lib/cn.js";

/** 开合菜单只转动箭头，模型名和档位保持在原来的位置。 */
export function ComposerTriggerTransition({ open, label, thoughtLabel }: {
  open: boolean;
  label: string;
  thoughtLabel: string | null;
}) {
  return (
    <>
      <span className="min-w-0 truncate">{label}</span>
      {thoughtLabel && (
        <span aria-hidden className="ml-1 max-w-24 shrink-0 truncate border-l border-border-hover pl-2 leading-none @max-[23rem]/editor:hidden">
          {thoughtLabel}
        </span>
      )}
      <ChevronDown className={cn("size-3.5 shrink-0 motion-safe:transition-transform", open && "rotate-180")} strokeWidth={1.8} />
    </>
  );
}

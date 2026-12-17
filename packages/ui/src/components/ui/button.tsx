import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../../lib/cn.js";

/**
 * Button —— shadcn 风格原语。
 *
 * 目录与命名照 ZCode：原语放 `components/ui/` 且**保持小写文件名**
 * （`button.tsx` / `dialog.tsx`），因为它们是按上游 shadcn 模板增删的；
 * 应用级组件才用 PascalCase。混用会让"哪些能直接从 registry 覆盖"变得模糊。
 *
 * 尺寸刻意做得很小（h-6 / h-7 / h-8）：桌面工具里按钮是高频次要动作，
 * 过大的点击目标会让密集列表与工具条变得稀疏。
 */
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap select-none transition-[background-color,border-color,color,opacity,scale] duration-100 ease-out motion-safe:enabled:active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-ring)] [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "bg-primary text-primary-foreground enabled:hover:bg-primary/80 enabled:active:opacity-90",
        outline:
          "border border-border text-foreground hover:border-border-hover hover:bg-input/50 aria-expanded:bg-input/50",
        secondary:
          "bg-secondary text-foreground hover:bg-secondary/80 aria-expanded:bg-secondary aria-expanded:text-foreground",
        ghost:
          "text-foreground-subtle hover:bg-hover hover:text-foreground aria-expanded:bg-selected aria-expanded:text-selected-foreground",
        danger: "bg-destructive text-destructive-foreground hover:opacity-90",
      },
      size: {
        xs: "h-6 px-2 text-ui-sm",
        sm: "h-7 px-2.5 text-ui-base",
        md: "h-8 px-3 text-ui-base",
        icon: "size-7 p-0",
        "icon-sm": "size-6 p-0",
        // 照 ZCode button.tsx 补齐两档图标尺寸（icon-xs / icon-md）：
        // icon-xs 用于 tab 内嵌关闭钮，icon-md 用于终端等面板工具条的主操作钮。
        "icon-xs": "size-5 p-0 rounded-sm",
        "icon-md": "size-7 p-0 rounded-lg",
      },
    },
    defaultVariants: { variant: "ghost", size: "sm" },
  },
);

export interface ButtonProps
  extends ComponentProps<"button">,
    VariantProps<typeof buttonVariants> {
  children?: ReactNode;
}

export function Button({
  className,
  variant,
  size,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { buttonVariants };

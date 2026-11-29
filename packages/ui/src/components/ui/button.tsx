import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes, ReactNode } from "react";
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
  "inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors select-none disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]",
  {
    variants: {
      variant: {
        primary:
          "bg-[var(--color-foreground)] text-[var(--color-background)] hover:opacity-88 active:opacity-78",
        secondary:
          "border border-[var(--color-border)] bg-[var(--color-panel)] text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)]",
        ghost:
          "text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]",
        danger: "bg-[var(--color-danger)] text-white hover:opacity-90",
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
  extends ButtonHTMLAttributes<HTMLButtonElement>,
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

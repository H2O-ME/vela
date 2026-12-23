import logoUrl from "../assets/vela-logo.png";
import { cn } from "../lib/cn.js";

// 模块求值即预加载品牌图（远早于 Workbench 挂载）：否则首帧先画出空白侧栏，
// 下一帧图片解码完成才补上帆船，开屏看起来像闪了一下。
if (typeof Image !== "undefined") {
  const preload = new Image();
  preload.src = logoUrl;
}

/**
 * Vela 品牌标记（用户提供的蓝色几何帆船）。
 *
 * 素材是透明底 PNG。原图画布四周有大片透明留白：可见帆船只占画布的
 * 52%×40%，直接按画布尺寸渲染会让图形看起来只有预期的一半。资源已按
 * alpha 内容边界裁切为 648×489，因此这里的 `h-*` 就是可见内容高度，
 * 不再按画布比例二次换算。
 *
 * 与 ZCode 的差异：ZCode `WindowsTopLeftLogo` 是 20px 深色圆角底座 + 白色 Z；
 * Vela 按用户要求保持透明底，不加底座、不做切片，直接按内容高度渲染。
 */
export function VelaLogoMark({
  className,
  variant = "color",
}: {
  className?: string;
  variant?: "color" | "watermark";
}) {
  return (
    <img
      src={logoUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="sync"
      className={cn(
        "shrink-0 select-none object-contain",
        variant === "watermark" && "opacity-[0.11] saturate-75 dark:opacity-20",
        className,
      )}
    />
  );
}

/** 标题栏徽标：透明底，可见内容高度 20px，与 ZCode `size-5` 标题栏徽标同高。 */
export function VelaLogoBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center", className)}
      aria-hidden="true"
    >
      <VelaLogoMark className="h-5 w-auto" />
    </span>
  );
}
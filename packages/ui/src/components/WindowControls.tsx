import { useEffect, useRef, useState, type ReactNode } from "react";
import { Minus, X } from "lucide-react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { WindowMaximizeIcon, WindowRestoreIcon } from "./icons/windowIcons.js";

/**
 * 自绘窗口控制按钮（Windows/Linux）。
 *
 * 对齐 ZCode `DesktopWindowControls`：28px 方块、16px 图标、1.5 线宽、
 * 2px 间距，图标用全亮前景色，关闭按钮 hover 使用 destructive 色。
 * 最大化/还原用 ZCode 的自绘窗口图形，而不是 Lucide 的 Square/Copy。
 * macOS 保留原生 traffic lights，因此这里在 darwin 下直接不渲染。
 *
 * 窗控的位置跟随侧栏状态：Side Pane 关闭时在 WorkspaceHeader 右侧，
 * 打开时移到 Side Header 右侧——与 ZCode 的 header/side-header 分工一致。
 */
export function WindowControls() {
  const controls = window.vela?.windowControls;
  const isDarwin = window.vela?.platform === "darwin";
  const [maximized, setMaximized] = useState(false);
  // 初态竞态守卫：getState() 的 Promise 与 onStateChanged 事件交错时，
  // 迟到的初态响应不能覆盖已收到的事件（用户在初态解析前就双击标题栏）。
  // 与 ZCode DesktopWindowControls 的 receivedEvent 守卫同语义。
  const receivedEventRef = useRef(false);

  useEffect(() => {
    if (!controls) return;
    let disposed = false;
    const off = controls.onStateChanged((state) => {
      receivedEventRef.current = true;
      setMaximized(state.maximized);
    });
    void controls.getState().then((state) => {
      if (!disposed && !receivedEventRef.current) setMaximized(state.maximized);
    });
    return () => {
      disposed = true;
      off();
    };
  }, [controls]);

  if (!controls || isDarwin) return null;

  return (
    <div className="flex shrink-0 items-center gap-0.5 app-no-drag">
      <WindowControlButton
        label={t("vela.window.minimize")}
        onClick={() => controls.minimize()}
      >
        <Minus className="size-4" strokeWidth={1.5} />
      </WindowControlButton>
      <WindowControlButton
        label={maximized ? t("vela.window.restore") : t("vela.window.maximize")}
        onClick={() => controls.toggleMaximize()}
      >
        {maximized ? (
          <WindowRestoreIcon className="size-4" strokeWidth={1.5} />
        ) : (
          <WindowMaximizeIcon className="size-4" strokeWidth={1.5} />
        )}
      </WindowControlButton>
      <WindowControlButton
        label={t("vela.window.close")}
        danger
        onClick={() => controls.close()}
      >
        <X className="size-4" strokeWidth={1.5} />
      </WindowControlButton>
    </div>
  );
}

function WindowControlButton({
  label,
  danger = false,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={cn(
        "flex size-7 items-center justify-center rounded-md text-foreground-subtle transition-colors duration-100",
        danger
          ? "hover:bg-destructive hover:text-destructive-foreground"
          : "hover:bg-[var(--color-hover)] hover:text-[var(--color-foreground)]",
      )}
    >
      {children}
    </button>
  );
}

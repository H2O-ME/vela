import { FolderOpen, SquareTerminal } from "lucide-react";
import { t } from "../../i18n/messages.js";

/**
 * 新标签页启动器。
 *
 * 照 ZCode `AnimatedSidePanePanel` 的 `openTabLauncher`（:831-850）与
 * `SidePaneLauncherRow`：
 *
 *   标题 `打开标签页`（text-ui-xl）
 *   两列栅格，每行 = 44px 图标底座 + 标题 + 描述 + 右侧「打开」胶囊
 *
 * ZCode 的条目来自 `resolveOpenTabLauncherItemIds`（桌面 Browser / 插件市场 /
 * Developer Tools / Sites / 侧边对话…）。Vela 只有文件与终端两种面板能力，
 * 因此只放两项——不为没有的服务伪造入口。
 */
export function SidePaneTabLauncher({
  onOpenFiles,
  onOpenTerminal,
}: {
  onOpenFiles(): void;
  onOpenTerminal(): void;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-[var(--color-background)] px-7 py-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <h2 className="pl-2 text-ui-lg font-semibold text-[var(--color-foreground)]">
          {t("sidePane.openTab")}
        </h2>
        <div className="grid min-w-0 grid-cols-1 gap-x-8 gap-y-1">
          <LauncherRow
            icon={<FolderOpen className="size-4" strokeWidth={1.8} />}
            label={t("fileManager.title")}
            description={t("sidePane.launcher.files")}
            onOpen={onOpenFiles}
          />
          <LauncherRow
            icon={<SquareTerminal className="size-4" strokeWidth={1.8} />}
            label={t("terminal.title")}
            description={t("sidePane.launcher.terminal")}
            onOpen={onOpenTerminal}
          />
        </div>
      </div>
    </div>
  );
}

function LauncherRow({
  icon,
  label,
  description,
  onOpen,
}: {
  icon: React.ReactNode;
  label: string;
  description: string;
  onOpen(): void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-4 rounded-xl px-2 py-3 transition-colors hover:bg-[var(--color-surface-hover)]">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-[var(--color-selected)] text-[var(--color-foreground-subtle)]">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="min-w-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
          {label}
        </span>
        <span className="min-w-0 truncate text-ui-sm text-[var(--color-foreground-subtle)]">
          {description}
        </span>
      </span>
      <button
        type="button"
        onClick={onOpen}
        className="shrink-0 rounded-full bg-[var(--color-selected)] px-3 py-1 text-ui-base text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        {t("common.open")}
      </button>
    </div>
  );
}

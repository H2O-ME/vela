import { ChevronRight, FolderOpen, SquareTerminal } from "lucide-react";
import { t } from "../../i18n/messages.js";

export function SidePaneTabLauncher({
  onOpenFiles,
  onOpenTerminal,
}: {
  onOpenFiles(): void;
  onOpenTerminal(): void;
}) {
  return (
    <div className="h-full min-h-0 min-w-0 overflow-y-auto p-4">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-1">
        <h2 className="mb-1 px-2 text-ui-base font-medium text-[var(--color-foreground)]">
          {t("sidePane.openTab")}
        </h2>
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
    <button
      type="button"
      onClick={onOpen}
      className="group flex min-w-0 items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] active:bg-[var(--color-selected)]"
    >
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-md bg-[var(--color-surface)] text-[var(--color-foreground-subtle)] group-hover:text-[var(--color-foreground)]">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere]">
        <span className="text-ui-base font-medium">{label}</span>
        <span className="text-ui-caption text-[var(--color-foreground-subtle)]">{description}</span>
      </span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-[var(--color-foreground-subtlest)] group-hover:text-[var(--color-foreground)]" />
    </button>
  );
}

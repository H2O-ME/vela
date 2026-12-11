import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Blocks, LoaderCircle, X } from "lucide-react";
import { useVelaServices } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";

/**
 * 插件市场弹窗（照 ZCode `settings/PluginStorePage` 的退役总览分支）。
 *
 * 数据走 `pluginsService.getOverview`：Vela 无安装体系，恒返回空目录 +
 * `capability.supported=false`，弹窗如实展示「未接入」空态，不渲染
 * 假的可安装列表（AGENTS.md「不要伪造入口」）。
 */
export function PluginStoreDialog({
  open,
  workspacePath,
  onClose,
}: {
  open: boolean;
  workspacePath: string | null;
  onClose(): void;
}) {
  const { pluginsService } = useVelaServices();
  const [loading, setLoading] = useState(false);
  const [supported, setSupported] = useState<boolean | null>(null);

  useEffect(() => {
    if (!open || !workspacePath) return;
    let cancelled = false;
    setLoading(true);
    void pluginsService
      .getOverview({ workspacePath })
      .then((result) => {
        if (!cancelled) setSupported(result.capability.supported);
      })
      .catch(() => {
        if (!cancelled) setSupported(false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, pluginsService, workspacePath]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--color-overlay)] p-4 animate-in fade-in-0 duration-100"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="plugin-store-title"
        className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-menu)] animate-in fade-in-0 zoom-in-95 duration-100"
      >
        <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-4 py-3">
          <Blocks className="size-4 shrink-0 text-[var(--color-foreground-subtle)]" strokeWidth={1.8} />
          <h2
            id="plugin-store-title"
            className="flex-1 truncate text-ui-base font-semibold text-[var(--color-foreground)]"
          >
            {t("workspace.openPluginsSettings")}
          </h2>
          <button
            type="button"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={onClose}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
          >
            <X className="size-4" strokeWidth={2} />
          </button>
        </div>
        <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
          {loading ? (
            <LoaderCircle className="size-5 animate-spin text-[var(--color-foreground-subtlest)]" strokeWidth={2} />
          ) : (
            <>
              <span className="text-ui-base text-[var(--color-foreground)]">
                {supported === false
                  ? t("plugins.unavailable")
                  : t("plugins.empty")}
              </span>
              <span className="max-w-sm text-ui-sm text-[var(--color-foreground-subtlest)]">
                {t("plugins.unavailableDescription")}
              </span>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

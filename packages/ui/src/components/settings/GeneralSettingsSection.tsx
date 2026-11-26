import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useVelaStore } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";

/**
 * 「常规」分区。
 *
 * 只展示 Host 真实提供的信息（app.info）：版本、平台、数据目录。
 * 不伪造"检查更新/开机自启"这类 Vela 还没有对应能力的开关。
 */
export function GeneralSettingsSection() {
  const appInfo = useVelaStore((state) => state.appInfo);
  const [copied, setCopied] = useState(false);

  const rows: Array<{ label: string; value: string; mono?: boolean; copyable?: boolean }> = [
    { label: t("settings.about.version"), value: appInfo?.version ?? "—" },
    { label: t("settings.about.platform"), value: platformLabel(appInfo?.platform) },
    {
      label: t("settings.about.dataDir"),
      value: appInfo?.dataDir ?? "—",
      mono: true,
      copyable: Boolean(appInfo?.dataDir),
    },
  ];

  async function copyDataDir(): Promise<void> {
    if (!appInfo?.dataDir) return;
    try {
      await navigator.clipboard.writeText(appInfo.dataDir);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      // 剪贴板被拒绝时保持静默：路径本身可选中复制，不额外弹错。
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-ui-base leading-6 text-[var(--color-foreground-subtle)]">
        {t("vela.settings.generalDescription")}
      </p>

      <div className="overflow-clip rounded-xl border border-[var(--color-border)] bg-[var(--color-card)]">
        {rows.map((row, index) => (
          <div
            key={row.label}
            className={
              index === 0
                ? "flex min-h-11 items-center gap-3 px-4 py-2.5"
                : "flex min-h-11 items-center gap-3 border-t border-[var(--color-border)]/60 px-4 py-2.5"
            }
          >
            <span className="w-24 shrink-0 text-ui-base text-[var(--color-foreground-subtle)]">
              {row.label}
            </span>
            <span
              className={
                row.mono
                  ? "min-w-0 flex-1 select-text break-all font-mono text-ui-sm text-[var(--color-foreground)]"
                  : "min-w-0 flex-1 truncate text-ui-base text-[var(--color-foreground)]"
              }
            >
              {row.value}
            </span>
            {row.copyable ? (
              <Button
                variant="ghost"
                size="icon-sm"
                title={copied ? t("vela.settings.copied") : t("vela.settings.copyPath")}
                aria-label={t("vela.settings.copyPath")}
                onClick={() => void copyDataDir()}
              >
                {copied ? (
                  <Check className="size-3.5" strokeWidth={2} />
                ) : (
                  <Copy className="size-3.5" strokeWidth={1.8} />
                )}
              </Button>
            ) : null}
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] px-4 py-3">
        <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)]">
          {t("vela.settings.description")}
        </p>
      </div>
    </div>
  );
}

function platformLabel(platform: string | undefined): string {
  if (!platform) return "—";
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return platform;
}

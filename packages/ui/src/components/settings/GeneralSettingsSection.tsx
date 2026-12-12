import { useState } from "react";
import { Check, Copy, FolderOpen } from "lucide-react";
import { useVelaStore } from "../../store/StoreProvider.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import { ApprovalNotificationSetting } from "./ApprovalNotificationSetting.js";
import {
  SettingsGroupCard,
  SettingsRow,
  settingsInputClass,
} from "./SettingsControls.js";

/**
 * 「常规」分区。
 *
 * 布局照 ZCode `GeneralSectionContent`：每个主题一张 `SettingsGroupCard`，
 * 行内左侧是标签与说明、右侧是控件，路径这类完整值放在行下方。
 *
 * 只摆 Vela 真实具备的信息：界面语言（当前只有简体中文，因此是只读值）、
 * 版本、平台、数据目录与密钥存储说明。ZCode 这一页还有办公模式、终端
 * Profile、HTTP 代理等设置，Vela 没有对应服务，不放空控件。
 */
export function GeneralSettingsSection({
  highlightedSettingId,
}: {
  /** 搜索定位目标行 id（宿主 searchTarget 派生；缺席不亮）。 */
  highlightedSettingId?: string | null;
} = {}) {
  const appInfo = useVelaStore((state) => state.appInfo);
  const [copied, setCopied] = useState(false);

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
      <SettingsGroupCard>
        <SettingsRow
          label={t("settings.locale")}
          description={t("vela.settings.localeDescription")}
          control={
            <span className="text-ui-base font-medium text-[var(--color-foreground)]">
              {t("vela.settings.localeValue")}
            </span>
          }
        />
        {window.vela?.platform === "win32" && (
          <ApprovalNotificationSetting
            settingId="general-approval-alerts"
            searchHighlighted={highlightedSettingId === "general-approval-alerts"}
          />
        )}
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          label={t("settings.about.version")}
          description={t("vela.settings.about.versionDescription")}
          control={
            <span className="text-ui-base font-medium tabular-nums text-[var(--color-foreground)]">
              {appInfo?.version ?? "—"}
            </span>
          }
        />
        <SettingsRow
          label={t("settings.about.platform")}
          description={t("vela.settings.about.platformDescription")}
          control={
            <span className="text-ui-base font-medium text-[var(--color-foreground)]">
              {platformLabel(appInfo?.platform)}
            </span>
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          settingId="general-data-dir"
          searchHighlighted={highlightedSettingId === "general-data-dir"}
          label={t("settings.about.dataDir")}
          description={t("vela.settings.about.dataDirDescription")}
          control={
            <Button
              variant="secondary"
              size="md"
              disabled={!appInfo?.dataDir}
              onClick={() => void copyDataDir()}
            >
              {copied ? (
                <Check className="size-3.5" strokeWidth={2} />
              ) : (
                <Copy className="size-3.5" strokeWidth={1.8} />
              )}
              {copied ? t("vela.settings.copied") : t("vela.settings.copyPath")}
            </Button>
          }
          detail={
            <div className="flex min-w-0 items-center gap-2">
              <FolderOpen
                className="size-4 shrink-0 text-[var(--color-foreground-subtle)]"
                strokeWidth={1.8}
              />
              <input
                readOnly
                aria-label={t("settings.about.dataDir")}
                value={appInfo?.dataDir ?? "—"}
                spellCheck={false}
                className={`${settingsInputClass} max-w-[560px] font-mono text-ui-sm`}
              />
            </div>
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          label={t("vela.settings.dataSecurity")}
          description={t("vela.settings.description")}
          control={
            <span className="rounded-md bg-[var(--color-surface)] px-2.5 py-1 text-ui-base font-medium text-[var(--color-foreground-subtle)]">
              {t("vela.settings.encrypted")}
            </span>
          }
        />
      </SettingsGroupCard>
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

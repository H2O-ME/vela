import { useEffect, useState } from "react";
import { t } from "../../i18n/messages.js";
import { SettingsRow, Toggle } from "./SettingsControls.js";

export function ApprovalNotificationSetting({
  settingId,
  searchHighlighted = false,
}: {
  /** 搜索定位目标行 id（宿主 searchTarget 派生）。 */
  settingId?: string;
  searchHighlighted?: boolean;
} = {}) {
  const bridge = window.vela?.approvalNotifications;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!bridge) return;
    let active = true;
    void bridge.getEnabled().then(
      (value) => { if (active) setEnabled(value); },
      () => { if (active) setError(t("approval.notifications.readError")); },
    );
    return () => { active = false; };
  }, [bridge]);

  async function change(next: boolean) {
    if (!bridge) return;
    setSaving(true);
    setError("");
    try {
      await bridge.setEnabled(next);
      setEnabled(next);
    } catch {
      setError(t("approval.notifications.saveError"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <SettingsRow settingId={settingId} searchHighlighted={searchHighlighted} label={t("approval.notifications.title")}
      description={t("approval.notifications.description")}
      control={<Toggle label={t("approval.notifications.title")} checked={enabled === true}
        disabled={enabled === null || saving} onChange={(next) => void change(next)} />}
      detail={error ? <span role="alert">{error}</span> : undefined}
    />
  );
}

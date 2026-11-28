import { t } from "../i18n/messages.js";

/** 中文时长：单位前留空格、最多两段，照 ZCode `formatWorkDuration`。 */
export function formatWorkDuration(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${t("chat.history.duration.day")}`);
  if (hours > 0) parts.push(`${hours} ${t("chat.history.duration.hour")}`);
  if (minutes > 0) parts.push(`${minutes} ${t("chat.history.duration.minute")}`);
  if (seconds > 0 || parts.length === 0) {
    parts.push(`${seconds} ${t("chat.history.duration.second")}`);
  }
  return parts.slice(0, 2).join(" ");
}

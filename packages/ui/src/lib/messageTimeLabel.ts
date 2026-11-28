/**
 * 消息时间标签（照 ZCode `v4/messageTimeLabel.ts`，Vela 只有 zh-CN 一种 locale）。
 * 同一天只给时间；昨天带前缀；同年「M月d日 HH:mm」；跨年带年份。
 * 「时」的位数随本地 12/24 小时制：12 小时制不补零（zh 为 24 小时制，补零）。
 */
import { t } from "../i18n/messages.js";

const FORMATTER_CACHE_LIMIT = 4_000;
const labelCache = new Map<string, string>();
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterOf(kind: "time" | "monthDayTime" | "yearMonthDayTime"): Intl.DateTimeFormat {
  const locale = "zh-CN";
  const cacheKey = `${locale}:${kind}`;
  const cached = formatterCache.get(cacheKey);
  if (cached) return cached;
  const hour = { hour: "2-digit" as const, minute: "2-digit" as const };
  const formatter = new Intl.DateTimeFormat(
    locale,
    kind === "time"
      ? hour
      : kind === "monthDayTime"
        ? { month: "numeric", day: "numeric", ...hour }
        : { year: "numeric", month: "numeric", day: "numeric", ...hour },
  );
  formatterCache.set(cacheKey, formatter);
  return formatter;
}

function cacheLabel(cacheKey: string, label: string): string {
  if (labelCache.size >= FORMATTER_CACHE_LIMIT) labelCache.clear();
  labelCache.set(cacheKey, label);
  return label;
}

function isSameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

export function formatMessageTimeLabel(timestamp: number, nowTimestamp = Date.now()): string | null {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  const messageDate = new Date(timestamp);
  const now = new Date(nowTimestamp);
  if (Number.isNaN(messageDate.getTime()) || Number.isNaN(now.getTime())) return null;

  const cacheKey = `${timestamp}:${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const cached = labelCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const timeText = formatterOf("time").format(messageDate);
  if (isSameDay(messageDate, now)) return cacheLabel(cacheKey, timeText);

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(messageDate, yesterday)) {
    return cacheLabel(cacheKey, t("chat.message.time.yesterday", { time: timeText }));
  }

  if (messageDate.getFullYear() === now.getFullYear()) {
    return cacheLabel(cacheKey, formatterOf("monthDayTime").format(messageDate));
  }
  return cacheLabel(cacheKey, formatterOf("yearMonthDayTime").format(messageDate));
}

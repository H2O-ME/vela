import { useEffect, useState } from "react";
import { t } from "../i18n/messages.js";
import { VelaHorizon } from "./VelaHorizon.js";

/** ZCode v4/ConversationDraftEmptyState 的分时问候。字号和换行交给所在内容列。 */
const GREETING_BOUNDARIES = [5, 9, 12, 14, 18, 23] as const;

export function getChatEmptyGreetingMessageId(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 9) return "chat.empty.greeting.morningEarly";
  if (hour >= 9 && hour < 12) return "chat.empty.greeting.morning";
  if (hour >= 12 && hour < 14) return "chat.empty.greeting.noon";
  if (hour >= 14 && hour < 18) return "chat.empty.greeting.afternoon";
  if (hour >= 18 && hour < 23) return "chat.empty.greeting.evening";
  return "chat.empty.greeting.lateNight";
}

export function getNextChatEmptyGreetingDelayMs(date = new Date()): number {
  const hour = GREETING_BOUNDARIES.find((value) => value > date.getHours());
  const next = new Date(date);
  if (hour === undefined) next.setDate(next.getDate() + 1);
  next.setHours(hour ?? GREETING_BOUNDARIES[0], 0, 0, 0);
  return Math.max(1, next.getTime() - date.getTime());
}

export function DraftGreeting() {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    const timeout = window.setTimeout(() => setDate(new Date()), getNextChatEmptyGreetingDelayMs(date));
    return () => window.clearTimeout(timeout);
  }, [date]);

  return (
    <div className="flex w-full flex-col items-center gap-3 pb-5 @md/conversation:gap-4 @md/conversation:pb-8 [@media(max-height:580px)]:gap-2! [@media(max-height:580px)]:pb-4!">
      <VelaHorizon />
      <h1 data-vela-draft-greeting="true" className="text-center text-ui-xl font-medium text-balance text-foreground @md/conversation:text-ui-welcome">
        {t(getChatEmptyGreetingMessageId(date))}
      </h1>
    </div>
  );
}

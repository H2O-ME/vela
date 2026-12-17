import { useCallback, useEffect, useRef, useState } from "react";
import type { ListSessionSubagentsResult } from "@vela/shared";
import { t } from "../../i18n/messages.js";
import { describeError } from "../../lib/errors.js";
import { formatMessageTimeLabel } from "../../lib/messageTimeLabel.js";
import type { OpenSubagentSideTabRequest } from "../../lib/sidePaneTabs.js";
import { useVelaServices, useVelaStore } from "../../store/StoreProvider.js";
import { ActivityAvatar, type ActivityAgent } from "../ConversationActivityCapsule.js";
import { Button } from "../ui/button.js";

type Page = ListSessionSubagentsResult["ended"];
type OpenSession = (request: OpenSubagentSideTabRequest) => void;

export function SubagentDirectoryPane({ sessionId, onOpen }: { sessionId: string; onOpen: OpenSession }) {
  const { agentService } = useVelaServices();
  const projection = useVelaStore((state) => state.activeSessionId === sessionId ? state.subagents : null);
  const [page, setPage] = useState<Page>({ items: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef(0);
  const load = useCallback(async (cursor?: string) => {
    const request = ++generation.current;
    setLoading(true);
    setError(undefined);
    try {
      const { ended } = await agentService.listSessionSubagents({ sessionId, endedCursor: cursor, endedLimit: 32 });
      if (request !== generation.current) return;
      setPage((previous) => cursor ? { ...ended, items: [...previous.items, ...ended.items] } : ended);
    } catch (cause) {
      if (request === generation.current) setError(describeError(cause));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [agentService, sessionId]);
  useEffect(() => {
    if (projection) void load();
    return () => { generation.current++; };
  }, [load, projection?.revision]);
  if (!projection) return null;
  const { running, endedTotal } = projection;
  return (
    <div className="h-full min-h-0 overflow-y-auto overscroll-contain bg-background px-2 py-3">
      {running.length > 0 && (
        <section className="mb-3">
          <h3 className="px-3 pb-1.5 text-ui-sm font-medium text-foreground-subtlest">{t("chat.statusPanel.running")} · {running.length}</h3>
          {running.map((item) => <DirectoryRow key={item.childSessionId} item={item} onOpen={onOpen} />)}
        </section>
      )}
      <section>
        <h3 className="px-3 pb-1.5 text-ui-sm font-medium text-foreground-subtlest">{t("chat.statusPanel.endedAgents")} · {endedTotal}</h3>
        {page.items.map((item) => <DirectoryRow key={item.childSessionId} item={item} onOpen={onOpen} />)}
        {error && <p role="alert" className="px-3 py-2 text-ui-sm text-destructive">{error}</p>}
        {(error || loading || page.nextCursor) && (
          <Button variant="ghost" size="sm" className="mt-2 ml-2" disabled={loading} onClick={() => void load(error ? undefined : page.nextCursor)}>
            {t(loading ? "common.loading" : error ? "common.refresh" : "chat.statusPanel.moreAgents")}
          </Button>
        )}
      </section>
    </div>
  );
}

function DirectoryRow({ item, onOpen }: { item: ActivityAgent; onOpen: OpenSession }) {
  const time = "endedAt" in item ? item.endedAt : item.startedAt;
  return (
    <button type="button" className="flex w-full min-w-0 items-start gap-3 rounded-lg px-3 py-2 text-left text-ui-base transition-colors hover:bg-hover"
      onClick={() => onOpen({ childSessionId: item.childSessionId, subagentType: item.subagentType, title: item.title })}>
      <span className="flex h-[1lh] w-5 shrink-0 items-center justify-center"><ActivityAvatar item={item} className="size-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium">{item.title}</span>
          {item.status !== "success" && <span className="shrink-0 text-ui-sm text-foreground-subtle">
            {t(item.status === "failed" ? "chat.capsule.activity.failed" : item.status === "cancelled" ? "chat.capsule.activity.stopped" : "chat.capsule.activity.running")}
          </span>}
        </span>
        {item.summary && item.summary !== item.title && <span className="mt-0.5 block truncate text-ui-sm text-foreground-subtle">{item.summary}</span>}
      </span>
      {time && <span className="shrink-0 text-ui-sm text-foreground-subtle">{formatMessageTimeLabel(time)}</span>}
    </button>
  );
}

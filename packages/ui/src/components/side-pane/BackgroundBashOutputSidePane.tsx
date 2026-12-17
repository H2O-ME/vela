import { useEffect, useRef, useState } from "react";
import { ArrowDown, LoaderCircle, RefreshCw } from "lucide-react";
import type { BackgroundBashOutput, BackgroundWorkTarget } from "@vela/shared";
import { t } from "../../i18n/messages.js";
import { describeError } from "../../lib/errors.js";
import { useBottomFollowingScroll } from "../../lib/scrollMask.js";
import { useVelaServices, useVelaStore } from "../../store/StoreProvider.js";
import { BackgroundWorkStop } from "../BackgroundWorkStop.js";
import { Button } from "../ui/button.js";

/** 与 ZCode useBackgroundBashOutput 一样，只在输出页可见且任务仍在运行时继续刷新。 */
function useBackgroundBashOutput({ sessionId, workId }: BackgroundWorkTarget, visible: boolean, status?: string) {
  const { agentService } = useVelaServices();
  const [result, setResult] = useState<BackgroundBashOutput>();
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const inFlight = useRef<Promise<BackgroundBashOutput> | null>(null);
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (inFlight.current) await inFlight.current.catch(() => undefined);
      if (disposed) return;
      try {
        const request = agentService.readBackgroundBashOutput({ sessionId, workId });
        inFlight.current = request;
        const next = await request;
        if (disposed) return;
        setError(undefined);
        setResult(next);
        if (next.kind === "output" && next.status === "running") timer = setTimeout(() => void poll(), 1000);
      } catch (cause) {
        if (!disposed) setError(describeError(cause));
      } finally {
        inFlight.current = null;
      }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [agentService, sessionId, workId, visible, revision, status]);
  return { result, error, refresh: () => setRevision((value) => value + 1) };
}

export function BackgroundBashOutputSidePane({ sessionId, workId, visible }: BackgroundWorkTarget & { visible: boolean }) {
  const current = useVelaStore((state) => state.activeSessionId === sessionId);
  const job = useVelaStore((state) => state.backgroundWorks.find((item) => item.workId === workId));
  const { result, error, refresh } = useBackgroundBashOutput({ sessionId, workId }, visible && current, job?.status);
  const output = result?.kind === "output" ? result : undefined;
  const status = job?.status ?? output?.status;
  const scroll = useBottomFollowingScroll(visible && current, output?.output);
  if (!current) return null;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-panel text-ui-base text-foreground-subtle">
      {error && <div role="alert" className="px-4 pt-3 text-destructive wrap-anywhere">{error}</div>}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3 text-ui-sm">
        {status === "running" && <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />}
        <span role="status">{result?.kind === "unavailable" ? t("chat.background.unavailable") : status ? t(`chat.background.${status}`) : error ? null : t("common.loading")}</span>
        {output?.truncated && <span>{t("chat.background.truncated")}</span>}
        {job && <BackgroundWorkStop sessionId={sessionId} job={job} />}
        <Button variant="ghost" size="icon-sm" className="ml-auto" title={t("common.refresh")} aria-label={t("common.refresh")} onClick={refresh}>
          <RefreshCw className="size-3.5" />
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        <div className="h-full overflow-auto overscroll-contain px-4 py-3" ref={scroll.scrollRef} onScroll={scroll.onScroll} style={scroll.maskStyle}>
          <div ref={scroll.contentRef}>
            {output && <pre className="font-mono text-ui-base leading-5 whitespace-pre-wrap wrap-anywhere text-foreground select-text">{output.output || t("chat.background.empty")}</pre>}
          </div>
        </div>
        {(scroll.maskData === "bottom" || scroll.maskData === "both") && (
          <Button variant="secondary" size="icon" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-sm"
            aria-label={t("chat.scrollToBottom")} onClick={() => {
              const element = scroll.scrollRef.current;
              if (element) element.scrollTop = element.scrollHeight;
            }}>
            <ArrowDown className="size-4" />
          </Button>
        )}
      </div>
    </div>
  );
}

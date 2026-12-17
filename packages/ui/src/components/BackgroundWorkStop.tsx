import { useState } from "react";
import { CircleStop } from "lucide-react";
import type { BackgroundBashJob } from "@vela/shared";
import { t } from "../i18n/messages.js";
import { describeError } from "../lib/errors.js";
import { useVelaServices } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";

/** 只禁用正在提交的按钮，是否仍在运行由会话投影决定。 */
export function BackgroundWorkStop({ sessionId, job }: { sessionId: string; job: BackgroundBashJob }) {
  const { agentService } = useVelaServices();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  if (!job.cancellable || job.status !== "running") return null;
  const stop = async () => {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      await agentService.cancelBackgroundWork({ sessionId, workId: job.workId });
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      {error && <span role="alert" className="text-ui-sm wrap-anywhere text-destructive">{error}</span>}
      <Button variant="ghost" size="xs" aria-busy={pending} disabled={pending} onClick={() => void stop()}
        className="pointer-events-auto relative ml-auto h-6 px-1.5 text-ui-base font-normal text-foreground">
        <CircleStop className="size-3" />{t("chat.statusPanel.runningStop")}
      </Button>
    </>
  );
}

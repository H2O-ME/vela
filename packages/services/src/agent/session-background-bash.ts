import type { BackgroundBashPort, BashExit } from "@vela/agent-core";
import {
  BACKGROUND_BASH_OUTPUT_MAX_BYTES, createId, formatLocalBashTaskNotification, nowMs,
  type BackgroundBashJob, type BackgroundBashOutput, type BackgroundWorkTarget,
} from "@vela/shared";
import type { SessionFramePublisher } from "../session-frame-publisher.js";
import { createServiceLogger } from "../service-logger.js";

interface Entry {
  job: BackgroundBashJob;
  controller: AbortController;
  output: Buffer;
  truncated: boolean;
  hidden?: boolean;
}

/** 任务由 Host 持有。快照和增量都只下发元数据，输出只在打开对应标签后读取。 */
export class SessionBackgroundBash implements BackgroundBashPort {
  private readonly sessions = new Map<string, Map<string, Entry>>();
  private readonly pending = new Set<Promise<void>>();
  private readonly logger = createServiceLogger("background-bash");
  private closing = false;

  constructor(
    private readonly frames: SessionFramePublisher,
    private readonly notify: (sessionId: string, text: string) => void,
  ) {}

  stateFor(sessionId: string): BackgroundBashJob[] {
    const entries = this.sessions.get(sessionId);
    if (!entries) return [];
    return [...entries.values()].filter((entry) => !entry.hidden).map((entry) => entry.job).reverse();
  }

  hasRunning(sessionId: string) {
    return this.stateFor(sessionId).some((job) => job.status === "running");
  }

  start({ sessionId, toolCallId, title, run }: Parameters<BackgroundBashPort["start"]>[0]): string {
    if (this.closing) throw new Error("session.host-closing");
    const entries = this.sessions.get(sessionId) ?? new Map<string, Entry>();
    if (entries.size >= 16) {
      const oldest = [...entries.values()].find((entry) => entry.job.status !== "running");
      if (!oldest) throw new Error("Too many background commands in this session");
      entries.delete(oldest.job.workId);
    }
    const workId = createId("evt");
    const entry: Entry = {
      job: { taskKind: "bash", workId, toolCallId, title, status: "running", startedAt: nowMs(), cancellable: true },
      controller: new AbortController(), output: Buffer.alloc(0), truncated: false,
    };
    entries.set(workId, entry);
    this.sessions.set(sessionId, entries);
    this.publish(sessionId);
    const operation = this.execute(sessionId, entry, run);
    this.pending.add(operation);
    void operation.then(() => this.pending.delete(operation), (error: unknown) => {
      this.pending.delete(operation);
      this.logger.warn("background result delivery failed", { workId, error: String(error) });
    });
    return workId;
  }

  private async execute(sessionId: string, entry: Entry, run: Parameters<BackgroundBashPort["start"]>[0]["run"]) {
    const append = (text: string) => {
      const chunk = Buffer.from(text, "utf8");
      const length = entry.output.length + chunk.length;
      const limit = BACKGROUND_BASH_OUTPUT_MAX_BYTES;
      entry.truncated ||= length > limit;
      entry.output = chunk.length >= limit ? Buffer.from(chunk.subarray(-limit)) :
        Buffer.concat([entry.output.subarray(Math.max(0, length - limit)), chunk]);
    };
    let result: BashExit;
    try {
      result = await run(entry.controller.signal, append);
    } catch (error) {
      append(error instanceof Error ? error.message : String(error));
      result = { exitCode: null, timedOut: false, signal: null, spawnError: true };
    }
    const { workId, toolCallId, title } = entry.job;
    if (this.closing || this.sessions.get(sessionId)?.get(workId) !== entry) return;
    const status = entry.controller.signal.aborted ? "cancelled" : result.timedOut ? "timed_out" :
      result.spawnError ? "spawn_error" : result.exitCode === 0 ? "completed" : "failed";
    entry.job = { ...entry.job, status, endedAt: nowMs(), cancellable: false };
    this.publish(sessionId);
    if (status !== "cancelled") {
      this.notify(sessionId, formatLocalBashTaskNotification({
        taskId: workId, toolUseId: toolCallId, status: status === "completed" ? "completed" : "failed",
        summary: `Background command "${title}" ${status}${result.exitCode == null ? "" : ` (exit code ${result.exitCode})`}`,
      }));
    }
  }

  read({ sessionId, workId }: BackgroundWorkTarget): BackgroundBashOutput {
    const entry = this.sessions.get(sessionId)?.get(workId);
    if (!entry) return { kind: "unavailable" };
    let start = 0;
    while (start < entry.output.length && (entry.output[start]! & 0xc0) === 0x80) start++;
    return { kind: "output", workId, status: entry.job.status, output: entry.output.toString("utf8", start), truncated: entry.truncated };
  }

  cancel({ sessionId, workId }: BackgroundWorkTarget): boolean {
    const entry = this.sessions.get(sessionId)?.get(workId);
    if (!entry?.job.cancellable) return false;
    entry.job = { ...entry.job, cancellable: false };
    entry.controller.abort();
    this.publish(sessionId);
    return true;
  }

  clearEnded(sessionId: string) {
    const entries = this.sessions.get(sessionId);
    if (!entries) return;
    // 已打开的输出标签仍能读到该任务，下一轮只清除胶囊中的已结束项。
    let changed = false;
    for (const entry of entries.values()) {
      if (entry.hidden || entry.job.status === "running") continue;
      entry.hidden = true;
      changed = true;
    }
    if (changed) this.publish(sessionId);
  }

  private publish(sessionId: string) {
    this.frames.broadcastState(sessionId, { backgroundWorks: this.stateFor(sessionId) });
  }

  forget(sessionId: string) {
    const entries = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    for (const entry of entries?.values() ?? []) if (entry.job.status === "running") entry.controller.abort();
  }

  async dispose() {
    this.closing = true;
    for (const id of this.sessions.keys()) this.forget(id);
    await Promise.allSettled(this.pending);
  }
}

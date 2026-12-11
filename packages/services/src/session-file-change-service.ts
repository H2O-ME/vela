import { nowMs, type TurnFileChangeItem, type TurnFileRewindPreview } from "@vela/shared";
import type { SessionRepository } from "./session-repository.js";
import type { ProjectRepository } from "./project-repository.js";
import type { SessionFramePublisher } from "./session-frame-publisher.js";
import { createServiceLogger } from "./service-logger.js";
import { applyTurnFileRewind, inspectRewindProgress, previewTurnFileRewind, type StoredTurnFileCheckpoint } from "./session-file-rewind.js";

function itemFor(entry: StoredTurnFileCheckpoint): TurnFileChangeItem {
  const stage = entry.rewindStage;
  return {
    relativePath: entry.relativePath, additions: entry.additions, deletions: entry.deletions,
    beforeContent: entry.beforeContent,
    afterContent: entry.afterContent,
    ...(entry.uncertain || stage === "needsReview" ? { uncertain: true } : {}),
    ...(stage ? { rewindState: stage === "applying" ? "needsReview" : stage } : {}),
  };
}

function resumePreview(entries: StoredTurnFileCheckpoint[]): TurnFileRewindPreview {
  const items = entries.filter((entry) => entry.rewindStage === "pending").map(itemFor);
  return {
    items, canApply: items.length > 0,
    restored: entries.filter((entry) => entry.rewindStage === "restored").map(itemFor),
    unsafe: entries.filter((entry) => entry.rewindStage === "needsReview").map((entry) =>
      ({ relativePath: entry.relativePath, reason: "uncertainWrite" })),
  };
}

export class SessionFileChangeService {
  private readonly busy = new Set<string>();

  constructor(private readonly sessions: SessionRepository, private readonly projects: ProjectRepository,
    private readonly frames: SessionFramePublisher) {}

  isRewinding(sessionId: string): boolean { return this.busy.has(sessionId); }

  fileChangesFor(sessionId: string, turnId: string): TurnFileChangeItem[] {
    return this.sessions.fileCheckpoints.read(sessionId, turnId)
      .filter((entry) => entry.revertedAt === null).map(itemFor);
  }

  async previewFileRewind(sessionId: string, turnId: string): Promise<TurnFileRewindPreview> {
    const root = this.requireProjectRoot(sessionId);
    const entries = this.sessions.fileCheckpoints.read(sessionId, turnId);
    if (!entries.some((entry) => entry.rewindStage)) return previewTurnFileRewind(root, entries);
    return resumePreview(await this.inspect(root, entries));
  }

  /** 旧库未记录逐文件身份，只有新版本已经登记的撤销才能进入恢复流程。 */
  async recoverInterruptedRewinds(): Promise<void> {
    for (const { sessionId, turnId } of this.sessions.fileCheckpoints.interruptedRewinds()) {
      const session = this.sessions.findById(sessionId);
      const project = session && this.projects.findById(session.projectId);
      if (project) await this.reconcile(sessionId, turnId, project.rootPath);
    }
  }

  async rewindFiles(sessionId: string, turnId: string, resume = false): Promise<TurnFileRewindPreview & { applied: boolean }> {
    if (this.busy.has(sessionId)) throw new Error("session.busy");
    this.busy.add(sessionId);
    try {
      return await this.apply(sessionId, turnId, this.requireProjectRoot(sessionId), resume);
    } finally {
      this.busy.delete(sessionId);
    }
  }

  private async inspect(root: string, entries: StoredTurnFileCheckpoint[]): Promise<StoredTurnFileCheckpoint[]> {
    const inspected: StoredTurnFileCheckpoint[] = [];
    for (const entry of entries) {
      if (!entry.rewindStage) continue;
      const stage = entry.revertedAt === null ? await inspectRewindProgress(root, entry) : "restored";
      inspected.push({ ...entry, rewindStage: stage });
    }
    return inspected;
  }

  private async reconcile(sessionId: string, turnId: string, root: string, notify = false) {
    const repository = this.sessions.fileCheckpoints;
    const entries = repository.read(sessionId, turnId);
    const inspected = await this.inspect(root, entries);
    if (!inspected.length || inspected.every((entry) => entry.revertedAt !== null)) return inspected;
    const prior = new Map(entries.map((entry) => [entry.relativePath, entry.rewindStage]));
    let changed = false;
    for (const entry of inspected) {
      if (entry.rewindStage && entry.rewindStage !== prior.get(entry.relativePath)) {
        repository.setRewindStage(sessionId, turnId, entry.relativePath, entry.rewindStage);
        changed = true;
      }
    }
    this.publishSummary(sessionId, turnId, inspected, notify || changed);
    return inspected;
  }

  private async apply(sessionId: string, turnId: string, root: string, resume: boolean) {
    const repository = this.sessions.fileCheckpoints;
    const entries = repository.read(sessionId, turnId);
    const recovering = entries.some((entry) => entry.rewindStage);
    let candidates = entries;
    if (recovering) {
      const inspected = await this.reconcile(sessionId, turnId, root);
      const preview = resumePreview(inspected);
      if (!preview.canApply || !resume) return { ...preview, applied: inspected.every((entry) => entry.rewindStage === "restored") };
      candidates = inspected.filter((entry) => entry.rewindStage === "pending");
    } else if (resume) {
      // 迟到的“继续”不能发起一轮新的撤销。
      return { ...await previewTurnFileRewind(root, entries), applied: false };
    }

    let started = false;
    let result: TurnFileRewindPreview & { applied: boolean };
    try {
      result = await applyTurnFileRewind(root, candidates,
        () => this.publishSummary(sessionId, turnId, repository.read(sessionId, turnId), true), {
          begin: (identities) => {
            if (!recovering) repository.beginRewind(sessionId, turnId, identities);
            started = true;
          },
          update: (path, stage, id) => repository.setRewindStage(sessionId, turnId, path, stage, id),
        });
    } catch (error) {
      // 可捕获异常已经完成补偿。若磁盘有不确定项，执行器会返回明细，保留恢复记录。
      if (started && !recovering) repository.discardRewind(sessionId, turnId);
      throw error;
    }
    if (!result.applied) {
      const uncertain = result.unsafe.filter((entry) => entry.reason === "uncertainWrite").map((entry) => entry.relativePath);
      repository.markUncertain(sessionId, turnId, uncertain);
      if (!recovering && started && uncertain.length === 0) repository.discardRewind(sessionId, turnId);
      else if (recovering || started) {
        const current = await this.reconcile(sessionId, turnId, root, true);
        return { ...resumePreview(current), applied: false };
      }
    } else if (recovering) {
      const current = repository.read(sessionId, turnId);
      return { ...resumePreview(current), applied: current.every((entry) => entry.revertedAt !== null) };
    }
    return result;
  }

  private publishSummary(sessionId: string, turnId: string, entries: StoredTurnFileCheckpoint[], notify: boolean): void {
    const finished = entries.every((entry) => entry.rewindStage === "restored");
    const markReverted = finished ? () => this.sessions.fileCheckpoints.markReverted(sessionId, turnId, nowMs()) : undefined;
    const header = this.sessions.readTurnHeader(sessionId, turnId);
    if (!header) { markReverted?.(); return; }
    const previous = header.fileChanges;
    const state = finished ? "reverted" as const : "interrupted" as const;
    if (!notify && previous?.state === state && !finished) return;
    const next = { ...header, fileChanges: {
      files: previous?.files ?? entries.length,
      additions: previous?.additions ?? entries.reduce((sum, entry) => sum + entry.additions, 0),
      deletions: previous?.deletions ?? entries.reduce((sum, entry) => sum + entry.deletions, 0),
      state, rewindRevision: (previous?.rewindRevision ?? 0) + 1,
    } };
    const seq = this.sessions.replaceRow(sessionId, next, markReverted);
    try {
      this.frames.publishPersistedRow(sessionId, seq, next);
    } catch (error) {
      createServiceLogger("file-rewind").warn("Could not publish committed rewind", { sessionId, turnId, error: String(error) });
    }
  }

  private requireProjectRoot(sessionId: string): string {
    const session = this.sessions.findById(sessionId);
    if (!session) throw new Error("session.not-found");
    const project = this.projects.findById(session.projectId);
    if (!project) throw new Error("project.not-found");
    return project.rootPath;
  }
}

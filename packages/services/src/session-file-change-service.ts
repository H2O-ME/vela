import { nowMs } from "@vela/shared";
import type { TurnFileChangeItem, TurnFileRewindPreview } from "@vela/shared";
import type { SessionRepository } from "./session-repository.js";
import type { ProjectRepository } from "./project-repository.js";
import type { SessionFramePublisher } from "./session-frame-publisher.js";
import { createServiceLogger } from "./service-logger.js";
import {
  applyTurnFileRewind,
  previewTurnFileRewind,
} from "./session-file-rewind.js";

/**
 * 轮级文件变更与撤销的宿主实现。
 *
 * 从 SessionRuntime 拆出（行数上限）：撤销需要读 checkpoint、校验项目根、
 * 回写文件、更新 turnHeader 四步，和 turn 编排本身没有共享状态，独立成类
 * 后 runtime 只保留"运行状态"这一件事。
 */
export class SessionFileChangeService {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly projects: ProjectRepository,
    private readonly frames: SessionFramePublisher,
  ) {}

  /** 明细只查 checkpoint 表；已撤销的条目不再出现在可撤销集合里。 */
  fileChangesFor(sessionId: string, turnId: string): TurnFileChangeItem[] {
    return this.sessions.fileCheckpoints
      .read(sessionId, turnId)
      .filter((entry) => entry.revertedAt === null)
      .map((entry) => ({
        relativePath: entry.relativePath,
        additions: entry.additions,
        deletions: entry.deletions,
        ...(entry.uncertain ? { uncertain: true } : {}),
      }));
  }

  previewFileRewind(
    sessionId: string,
    turnId: string,
  ): Promise<TurnFileRewindPreview> {
    return previewTurnFileRewind(
      this.requireProjectRoot(sessionId),
      this.sessions.fileCheckpoints.read(sessionId, turnId),
    );
  }

  async rewindFiles(
    sessionId: string,
    turnId: string,
  ): Promise<TurnFileRewindPreview & { applied: boolean }> {
    const rootPath = this.requireProjectRoot(sessionId);
    const result = await applyTurnFileRewind(
      rootPath,
      this.sessions.fileCheckpoints.read(sessionId, turnId),
      (preview) => this.recordRewind(sessionId, turnId, preview.items),
    );
    if (!result.applied) {
      this.sessions.fileCheckpoints.markUncertain(sessionId, turnId,
        result.unsafe.filter((item) => item.reason === "uncertainWrite").map((item) => item.relativePath));
    }
    return result;
  }

  private recordRewind(sessionId: string, turnId: string, items: TurnFileChangeItem[]): void {
    const markReverted = () => this.sessions.fileCheckpoints.markReverted(sessionId, turnId, nowMs());
    const header = this.sessions
      .readRows(sessionId)
      .find((row) => row.kind === "turnHeader" && row.turnId === turnId);
    if (header && header.kind === "turnHeader") {
      const previous = header.fileChanges;
      const next = {
        ...header,
        fileChanges: {
          additions:
            previous?.additions ??
            items.reduce((sum, item) => sum + item.additions, 0),
          deletions:
            previous?.deletions ??
            items.reduce((sum, item) => sum + item.deletions, 0),
          files: previous?.files ?? items.length,
          state: "reverted" as const,
        },
      };
      // 走 row.upserted 而不是本地改 header：撤销状态必须在所有窗口一致，
      // 也要能作为 delta 进入后续 resync 的快照。
      const seq = this.sessions.replaceRow(sessionId, next, markReverted);
      // A broken subscriber cannot undo the disk operation after its database commit.
      try {
        this.frames.publishPersistedRow(sessionId, seq, next);
      } catch (error) {
        createServiceLogger("file-rewind").warn("Could not publish committed rewind", { sessionId, turnId, error: String(error) });
      }
    } else {
      // Legacy records may have checkpoints without a readable turn header.
      markReverted();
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

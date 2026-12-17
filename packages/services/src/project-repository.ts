import type { DatabaseSync } from "node:sqlite";
import type { VelaDb } from "@vela/db";
import { projects } from "@vela/db/schema";
import { createId, nowMs, type Project, type ProjectAddInput, type ProjectChange, type ProjectSelection, type ProjectSelectionInput } from "@vela/shared";
import { Emitter, type Event } from "@vela/rpc";
import { readRow, readRows } from "./sqlite-util.js";

/**
 * 项目仓储。
 *
 * 分层与 ZCode `services/src/project-storage/project-repository.ts` 一致：
 * 服务层只依赖仓储接口，仓储负责 SQL 与行 ↔ 领域对象的映射。
 * 领域对象在这里构造，不让 Drizzle 的行类型泄漏到上层——否则 schema 一改，
 * UI 与协议层会跟着连锁改动。
 *
 * 关于"删除"：采用软删除（deleted_at），因为会话行、执行记录都外键挂在项目上。
 * 硬删除会让用户误点一次就永久丢失所有历史。ZCode 同样用 deleted 标记。
 */
export class ProjectRepository {
  constructor(
    private readonly db: VelaDb,
    private readonly sqlite: DatabaseSync,
  ) {}

  // 侧栏项目的实时源（ZCode 项目列表是推送态；会话事件同款模式）。
  private readonly changes = new Emitter<ProjectChange>();
  readonly onDidChange: Event<ProjectChange> = (listener) => this.changes.event(listener);

  list(): Project[] {
    const rows = readRows<ProjectRow>(
      this.sqlite,
      "SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY pinned DESC, position ASC, created_at ASC",
    );
    return rows.map(toProject);
  }

  findById(projectId: string): Project | null {
    const row = readRow<ProjectRow>(
      this.sqlite,
      "SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL",
      projectId,
    );
    return row ? toProject(row) : null;
  }

  findByRootPath(rootPath: string): Project | null {
    const row = readRow<ProjectRow>(
      this.sqlite,
      "SELECT * FROM projects WHERE root_path = ? AND deleted_at IS NULL",
      rootPath,
    );
    return row ? toProject(row) : null;
  }

  add(input: ProjectAddInput): Project {
    const existing = this.findByRootPath(input.rootPath);
    // 同一目录重复添加是常见误操作；直接返回既有项目而不是报错或产生重复行。
    if (existing) return existing;

    const now = nowMs();
    const project: Project = {
      id: createId("prj"),
      name: input.name ?? deriveName(input.rootPath),
      rootPath: input.rootPath,
      pinned: false,
      position: this.nextPosition(),
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null,
    };

    this.sqlite
      .prepare(
        "INSERT INTO projects (id, name, root_path, pinned, position, created_at, updated_at, last_opened_at) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(
        project.id,
        project.name,
        project.rootPath,
        project.pinned ? 1 : 0,
        project.position,
        project.createdAt,
        project.updatedAt,
        project.lastOpenedAt,
      );

    this.changes.fire({ kind: "upserted", project });
    return project;
  }

  update(projectId: string, patch: { name?: string; pinned?: boolean }): Project {
    const current = this.findById(projectId);
    if (!current) throw new Error("project.not-found");

    const name = patch.name ?? current.name;
    const pinned = patch.pinned ?? current.pinned;
    const updatedAt = nowMs();

    this.sqlite
      .prepare("UPDATE projects SET name = ?, pinned = ?, updated_at = ? WHERE id = ?")
      .run(name, pinned ? 1 : 0, updatedAt, projectId);

    const next = { ...current, name, pinned, updatedAt };
    this.changes.fire({ kind: "upserted", project: next });
    return next;
  }

  touchOpened(projectId: string): Project {
    const current = this.findById(projectId);
    if (!current) throw new Error("project.not-found");
    const now = nowMs();
    this.sqlite
      .prepare("UPDATE projects SET last_opened_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, projectId);
    return { ...current, lastOpenedAt: now, updatedAt: now };
  }

  softDelete(projectId: string): void {
    this.sqlite
      .prepare("UPDATE projects SET deleted_at = ? WHERE id = ?")
      .run(nowMs(), projectId);
    this.changes.fire({ kind: "removed", projectId });
  }

  /**
   * 上次落位（`settings` KV，键 `lastProjectSelection`，值 JSON）。
   * 与项目列表关系：只认仍存在的项目；会话单独复验，避免已归档/已删会话
   * 被启动恢复重新订阅。旧行里删除只是丢弃会话位，项目位仍可用。
   * 解析形状由 shared schema 把关：坏 JSON 按缺席处理，与首选模型偏好同纪律。
   */
  readLastSelection(): ProjectSelection | null {
    const row = readRow<{ value: string }>(
      this.sqlite,
      "SELECT value FROM settings WHERE key = ?",
      LAST_PROJECT_SELECTION_SETTING_KEY,
    );
    if (!row) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const candidate = parsed as Record<string, unknown>;
    const projectId = candidate.projectId;
    if (typeof projectId !== "string" || projectId.length === 0) return null;
    if (!this.findById(projectId)) return null;
    let sessionId: string | null = null;
    if (typeof candidate.sessionId === "string" && candidate.sessionId.length > 0) {
      sessionId = candidate.sessionId;
      const session = readRow<{ project_id: string; archived: number }>(
        this.sqlite,
        "SELECT project_id, archived FROM sessions WHERE id = ? AND deleted_at IS NULL",
        sessionId,
      );
      if (!session || session.project_id !== projectId || session.archived === 1) {
        sessionId = null;
      }
    } else if (candidate.sessionId !== null && candidate.sessionId !== undefined) {
      return null;
    }
    return { projectId, sessionId };
  }

  /** 已落位选择才允许写入（照 pane 选择持久化：导航完整落地后再记，不记在途意图）。 */
  writeLastSelection(input: ProjectSelectionInput): ProjectSelection {
    const projectId = input.projectId;
    if (!this.findById(projectId)) throw new Error("project.not-found");
    const sessionId = input.sessionId ?? null;
    if (sessionId !== null) {
      const session = readRow<{ project_id: string; archived: number }>(
        this.sqlite,
        "SELECT project_id, archived FROM sessions WHERE id = ? AND deleted_at IS NULL",
        sessionId,
      );
      if (!session || session.project_id !== projectId || session.archived === 1) {
        throw new Error("session.not-found");
      }
    }
    const value: ProjectSelection = { projectId, sessionId };
    this.sqlite
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
      .run(LAST_PROJECT_SELECTION_SETTING_KEY, JSON.stringify(value), nowMs());
    return value;
  }

  private nextPosition(): number {
    const row = readRow<{ max_position: number }>(
      this.sqlite,
      "SELECT COALESCE(MAX(position), -1) AS max_position FROM projects",
    );
    return (row?.max_position ?? -1) + 1;
  }

  /** 仅用于验证 Drizzle 接入可用；业务查询统一走 node:sqlite 以保持行为可预测。 */
  async countWithDrizzle(): Promise<number> {
    const rows = await this.db.select({ id: projects.id }).from(projects);
    return rows.length;
  }
}

/** 工作区落位记录的 settings KV 键（与 preferredModel 同表不同键）。 */
const LAST_PROJECT_SELECTION_SETTING_KEY = "lastProjectSelection";

interface ProjectRow {
  id: string;
  name: string;
  root_path: string;
  pinned: number;
  position: number;
  created_at: number;
  updated_at: number;
  last_opened_at: number | null;
  deleted_at: number | null;
}

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    rootPath: row.root_path,
    pinned: row.pinned === 1,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastOpenedAt: row.last_opened_at,
  };
}

/** 从路径推导项目名：取最后一段，Windows 与 POSIX 分隔符都要处理。 */
function deriveName(rootPath: string): string {
  const segments = rootPath.split(/[\\/]/).filter((segment) => segment.length > 0);
  const last = segments.at(-1);
  return last ?? rootPath;
}

/**
 * Composer 草稿的作用域与本地持久化。
 *
 * 对齐 ZCode `v4/composer/composerDraftStore.ts`：
 * - 草稿按作用域隔离，不是全局一份文本。切任务 / 切项目再回来，原草稿还在；
 * - 已有任务按任务 id 隔离，草稿页按项目 id 隔离（对应 ZCode 的 `__draft__` 根）；
 * - 只持久化非空文本，空白文本视为清除；
 * - localStorage 不可用（隐私模式 / 配额满）时退化为内存草稿，不影响输入。
 *
 * 作用域里不含 hostId：Vela 是单机单 Host，ZCode 的多 Host 场景在这里不存在。
 */
const STORAGE_KEY = "vela.composer-drafts:v1";

export interface ComposerScopeSource {
  activeSessionId: string | null;
  activeProjectId: string | null;
}

/** 当前 composer 属于哪个草稿作用域；没有项目也没有会话时返回 null。 */
export function composerScopeKey(source: ComposerScopeSource): string | null {
  if (source.activeSessionId) return `session:${source.activeSessionId}`;
  if (source.activeProjectId) return `draft:${source.activeProjectId}`;
  return null;
}

export function readComposerDrafts(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    // 只接受非空字符串：旧版本/手改过的存储不能把 null、对象带进状态。
    const drafts: Record<string, string> = {};
    for (const [scope, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.trim().length > 0) drafts[scope] = value;
    }
    return drafts;
  } catch {
    // 损坏的 JSON 不值得让整个工作台启动失败；丢弃后按无草稿处理。
    return {};
  }
}

export function writeComposerDrafts(drafts: Record<string, string>): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (Object.keys(drafts).length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
    }
  } catch {
    // 持久化失败只影响下次启动能否恢复草稿；内存状态仍然可用。
  }
}
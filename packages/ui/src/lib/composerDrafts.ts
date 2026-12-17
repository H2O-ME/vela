/**
 * Composer 草稿的作用域与本地持久化。
 *
 * 对齐 ZCode `v4/composer/composerDraftStore.ts`：
 * - 草稿按作用域隔离，不是全局一份文本。切任务 / 切项目再回来，原草稿还在；
 * - 已有任务按任务 id 隔离，草稿页按项目 id 隔离（对应 ZCode 的 `__draft__` 根）；
 * - 只持久化非空文本，空白文本视为清除；
 * - localStorage 不可用（隐私模式 / 配额满）时退化为内存草稿，不影响输入；
 * - 输入节流：按键不直接写盘，350ms 防抖合并后落一次；
 *   `pagehide` / `blur` 立即落盘 pending 草稿（关窗 / 刷新 / 切窗口不丢字）。
 *
 * 作用域里不含 hostId：Vela 是单机单 Host，ZCode 的多 Host 场景在这里不存在。
 */
const STORAGE_KEY = "vela.composer-drafts:v1";

/** 草稿落盘防抖窗口（照 ZCode `ConversationComposer.scheduleDraftPersist` 的 350ms）。 */
export const COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS = 350;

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
    const entries = Object.entries(drafts).filter(([, text]) => text.trim().length > 0);
    if (entries.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // 持久化失败只影响下次启动能否恢复草稿；内存状态仍然可用。
  }
}

/**
 * 草稿落盘调度器（照 ZCode `scheduleDraftPersist` + `pagehide`/`blur` flush）。
 *
 * 模块级单例：所有 scope 共用同一防抖窗口与同一 pending 快照——
 * 按键只更新 pending 并重置 350ms 计时；`pagehide`/`blur` 触发
 * `flushPendingComposerDrafts` 立即落盘尚未到期的那一拍。
 * 发送成功用删除后的整份快照替换 pending，避免旧文本再次落盘。
 */
let pendingDrafts: Record<string, string> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function flushPendingComposerDrafts(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (pendingDrafts !== null) {
    writeComposerDrafts(pendingDrafts);
    pendingDrafts = null;
  }
}

/** 安排一次防抖落盘；连续输入只保留最后一次计时。 */
export function scheduleComposerDraftsPersist(
  drafts: Record<string, string>,
): void {
  pendingDrafts = drafts;
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushPendingComposerDrafts();
  }, COMPOSER_DRAFT_PERSIST_DEBOUNCE_MS);
}

/** 取消未落盘的草稿写入（发送成功清草稿时调用）。 */
export function cancelPendingComposerDrafts(): void {
  pendingDrafts = null;
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

/**
 * 挂载关窗/切窗口落盘：`pagehide`（刷新/关闭）与 `blur`（失焦）
 * 时把防抖窗口里还没落盘的草稿立即写下。返回清理函数。
 */
export function installComposerDraftLifecycleFlush(): () => void {
  if (typeof window === "undefined") return () => undefined;
  const flush = () => flushPendingComposerDrafts();
  window.addEventListener("pagehide", flush);
  window.addEventListener("blur", flush);
  return () => {
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("blur", flush);
    flushPendingComposerDrafts();
  };
}
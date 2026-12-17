import { t, type MessageId } from "../i18n/messages.js";

/**
 * 服务层稳定错误码 → 用户可读文案。
 *
 * 对齐 ZCode `ChatErrorBanner.resolveChatErrorBannerDisplayMessage`：
 * RPC 返回的内部错误码不能原样弹给用户，也不能靠字符串前缀猜。
 * 这里只收录 Vela 服务层确实会抛出的码；未收录的错误保留原文，
 * 方便定位问题，而不是编一个可能误导用户的说明。
 */
const ERROR_MESSAGES: Record<string, MessageId> = {
  "project.active-work": "approval.projectActive",
  "session.active-work": "approval.sessionActive",
  "session.archived": "approval.archived",
  "session.busy": "vela.error.sessionBusy",
  "goal.active-turn": "vela.error.sessionBusy",
  "goal.model-unavailable": "vela.error.modelNotConfigured",
  "queue.command-kind-mismatch": "chat.queue.commandKindMismatch",
  "session.not-found": "vela.error.sessionNotFound",
  "session.model-not-configured": "vela.error.modelNotConfigured",
  "session.subscribe-timeout": "vela.error.subscribeTimeout",
  "project.not-found": "vela.error.projectNotFound",
  "provider.not-found": "vela.error.providerNotFound",
  "provider.model-unavailable": "vela.error.modelUnavailable",
  "provider.persist-failed": "vela.error.providerPersistFailed",
  "provider.credential-unavailable": "vela.error.credentialUnavailable",
  "provider.credential-storage-unavailable": "vela.error.credentialStorageUnavailable",
  "permission.not-found": "vela.error.permissionNotFound",
};

export function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const messageId = ERROR_MESSAGES[raw];
  return messageId ? t(messageId) : raw;
}

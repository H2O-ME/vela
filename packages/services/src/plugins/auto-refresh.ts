/**
 * 官方市场自动刷新节流（照 ZCode `officialMarketplaceAutoRefresh` 的
 * `claimMarketplaceAutoRefresh` 语义，模块级单写者版）。
 *
 * 规则：10 分钟窗内只发起一次自动刷新；窗判据同时看模块级占位时间与
 * 记录的 lastUpdated（上次成功刷新时间）——两者取新者。发起即占位，
 * 失败/在飞不重复发起；进程重启后占位重置、lastUpdated 仍在，两道门
 * 任一未过窗都不重复打网。手动刷新不受此节流影响。
 */
const AUTO_REFRESH_WINDOW_MS = 10 * 60 * 1000;

const autoRefreshClaimedAt = new Map<string, number>();

/** 能否本进程自动刷新该市场：10 分钟窗内只 claim 一次（claim 成功即占位）。 */
export function claimMarketplaceAutoRefresh(
  id: string,
  lastUpdated: string | undefined,
): boolean {
  const now = Date.now();
  const claimedAt = autoRefreshClaimedAt.get(id);
  if (claimedAt !== undefined && now - claimedAt < AUTO_REFRESH_WINDOW_MS) {
    return false;
  }
  if (lastUpdated) {
    const updatedAt = Date.parse(lastUpdated);
    if (!Number.isNaN(updatedAt) && now - updatedAt < AUTO_REFRESH_WINDOW_MS) {
      autoRefreshClaimedAt.set(id, now);
      return false;
    }
  }
  autoRefreshClaimedAt.set(id, now);
  return true;
}

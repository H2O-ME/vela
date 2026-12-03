/**
 * 权限规则主体归一化（照 ZCode `core/src/permission/rule-matching.ts`）。
 *
 * WebFetch 的「本会话始终允许」记的是域名主体而不是原始 URL：
 * 绝对路径会因 query/路径差异反复弹审批，过宽的前缀又可能放过同站其他路径。
 * 两侧（Host 生成审批选项、agent-core 裁决时算 invocationScope）共用同一函数，
 * 避免各写一份导致授权规则生成与匹配永远对不上。
 */
export function domainRuleSubject(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
    return hostname.length > 0 ? `domain:${hostname}` : null;
  } catch {
    return null;
  }
}

/** WebFetch 的规则主体集合；当前只有域名主体（ZCode 同款）。 */
export function webFetchRuleSubjects(url: string): string[] {
  const domain = domainRuleSubject(url);
  return domain ? [domain] : [];
}

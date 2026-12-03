import { webFetchRuleSubjects, type PermissionOption } from "@vela/shared";
import type { PermissionRequest as RuntimePermissionRequest } from "@vela/agent-core";

/**
 * 组装审批选项（ZCode PermissionDialog 渲染 `request.options` 的宿主化）：
 * 选项由 Host 生成并随 `pendingInteractions` 下发，UI 只按 optionId 渲染
 * 本地化标签，不再自行编排规则形状。
 *
 * "本会话始终允许"的规则粒度见 `sessionRuleContentFor`（ZCode
 * `PROJECT_RULE_INPUT_KEYS` 同键集）。持久化规则（跨会话）依赖规则存储服务，
 * Vela 未实现，不下发。
 */
export function buildPermissionOptions(
  request: RuntimePermissionRequest,
): PermissionOption[] {
  const ruleContent = sessionRuleContentFor(request);
  // 顺序照 ZCode 审批窗的惯例：允许在首位（默认选中、数字键 1），拒绝收尾。
  return [
    { optionId: "allow" },
    {
      optionId: "allowSession",
      permissionUpdates: [
        {
          type: "addRules",
          behavior: "allow",
          rules: [
            {
              toolName: request.toolName,
              ...(ruleContent !== null ? { ruleContent } : {}),
            },
          ],
        },
      ],
    },
    { optionId: "deny" },
  ];
}

/**
 * "本会话始终允许"的规则粒度照 ZCode `PROJECT_RULE_INPUT_KEYS`：
 * 按优先级取第一个非空字符串入参。Bash 记命令首词（`npm run build` →
 * `Bash:npm`，词边界前缀匹配，`npm-test` 照常询问）；文件工具记
 * file_path/path，搜索记 pattern，WebFetch 记 url；其它工具记整个工具。
 * 持久化规则（跨会话）依赖规则存储服务，Vela 未实现，不下发。
 */
const RULE_INPUT_KEYS = [
  "command",
  "file_path",
  "path",
  "pattern",
  "url",
] as const;

function sessionRuleContentFor(
  request: RuntimePermissionRequest,
): string | null {
  const input = request.input;
  if (typeof input !== "object" || input === null) return null;
  const record = input as Record<string, unknown>;
  // 修复依据：ZCode `ruleSubjects()` 对 WebFetch 记域名主体（`domain:host`），
  // 与 agent-core 裁决侧共用 webFetchRuleSubjects，保证授权生成/匹配同粒度。
  if (request.toolName === "WebFetch" && typeof record.url === "string") {
    return webFetchRuleSubjects(record.url)[0] ?? null;
  }
  for (const key of RULE_INPUT_KEYS) {
    const value = record[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed.length === 0) continue;
    if (key === "command") {
      const firstWord = trimmed.split(/\s+/)[0];
      return firstWord !== undefined && firstWord.length > 0 ? firstWord : null;
    }
    return trimmed;
  }
  return null;
}

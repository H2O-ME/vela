import type { PermissionOption } from "@vela/shared";
import { dirname } from "node:path";
import { permissionRuleScope, type PermissionRequest as RuntimePermissionRequest } from "@vela/agent-core";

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
  if (request.externalRead) {
    const { kind, path } = request.externalRead;
    const options: PermissionOption[] = [{ optionId: "allow", description: path }];
    if (kind === "file") options.push({ optionId: "allowReadFile", description: path });
    options.push({ optionId: "allowReadDirectory", description: kind === "directory" ? path : dirname(path) });
    options.push({ optionId: "deny" });
    return options;
  }
  const ruleContent = permissionRuleScope(request);
  if (!ruleContent && ["Bash", "Read", "Write", "Edit", "WebFetch"].includes(request.toolName)) {
    return [{ optionId: "allow" }, { optionId: "deny" }];
  }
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
              ...(ruleContent !== null ? { ruleContent, match: "exact" as const } : {}),
            },
          ],
        },
      ],
    },
    { optionId: "deny" },
  ];
}

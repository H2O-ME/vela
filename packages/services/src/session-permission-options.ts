import type { PermissionOption } from "@vela/shared";
import type { PermissionRequest as RuntimePermissionRequest } from "@vela/agent-core";

/**
 * 组装审批选项（ZCode PermissionDialog 渲染 `request.options` 的宿主化）：
 * 选项由 Host 生成并随 `pendingInteractions` 下发，UI 只按 optionId 渲染
 * 本地化标签，不再自行编排规则形状。
 *
 * "本会话始终允许"的规则粒度照 ZCode 的会话记忆：Bash 记命令首词
 * （如 `npm run build` → 规则 `Bash:npm`，按词边界前缀匹配：之后
 * npm 开头的命令不再询问，`npm-test` 与其它命令照常询问）；其它工具记整个工具（与旧行为一致）。
 * 持久化规则（跨会话）依赖规则存储服务，Vela 未实现，不下发。
 */
export function buildPermissionOptions(request: RuntimePermissionRequest): PermissionOption[] {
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

function sessionRuleContentFor(request: RuntimePermissionRequest): string | null {
  if (request.toolName !== "Bash") return null;
  const input = request.input;
  if (typeof input !== "object" || input === null) return null;
  const command = (input as { command?: unknown }).command;
  if (typeof command !== "string") return null;
  const firstWord = command.trim().split(/\s+/)[0];
  return firstWord !== undefined && firstWord.length > 0 ? firstWord : null;
}

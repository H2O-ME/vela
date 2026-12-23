import type { PermissionOption } from "@vela/shared";
import { dirname } from "node:path";
import { permissionRuleScope, type PermissionRequest as RuntimePermissionRequest } from "@vela/agent-core";

/**
 * 组装审批选项（ZCode PermissionDialog 渲染 `request.options` 的宿主化）：
 * 选项由 Host 生成并随 `pendingInteractions` 下发，UI 只按 optionId 渲染
 * 本地化标签，不再自行编排规则形状。
 *
 * "本会话始终允许"的规则粒度与裁决侧共用 `permissionRuleScope`
 * （ZCode `PROJECT_RULE_INPUT_KEYS` 同键集）。WebFetch 记域名主体
 * （`domain:host`），授权生成与规则匹配因此同粒度：同一站点不同路径不反复弹窗。
 * 持久化规则（跨会话）依赖规则存储服务，Vela 未实现，不下发。
 */
export function buildPermissionOptions(
  request: RuntimePermissionRequest,
): PermissionOption[] {
  // 工作区外只读授权：选项针对具体路径，不提供会话级规则——授权范围是
  // 一次性的 ExternalReadScope（ZCode 外部路径审批的宿主化）。
  if (request.externalRead) {
    const { kind, path } = request.externalRead;
    const options: PermissionOption[] = [{ optionId: "allow", description: path }];
    if (kind === "file") options.push({ optionId: "allowReadFile", description: path });
    options.push({ optionId: "allowReadDirectory", description: kind === "directory" ? path : dirname(path) });
    options.push({ optionId: "deny" });
    return options;
  }
  // guarded 危险命令只允许单次批准（ZCode user-once），不提供会话或持久化规则。
  if (request.singleApproval) {
    return [{ optionId: "allow" }, { optionId: "deny" }];
  }
  const ruleContent = permissionRuleScope(request);
  // 修复依据：这五个工具必须带 ruleContent 才能给会话免确认。
  // 没有可识别入参时（例如 WebFetch 收到 `example.com` 这类无 scheme 字符串，
  // 解析不出域名主体）下发无 ruleContent 的 allowSession 会退化成
  // 「整工具免确认」，整个会话内任意域名/命令都不再弹审批——这是过度授权。
  // 安全出口：拿不到粒度就只留「允许一次 / 拒绝」，让用户逐次决定。
  if (
    !ruleContent &&
    ["Bash", "Read", "Write", "Edit", "WebFetch"].includes(request.toolName)
  ) {
    return [{ optionId: "allow" }, { optionId: "deny" }];
  }
  // 顺序照 ZCode 审批窗的惯例：允许在首位（默认选中、数字键 1），拒绝收尾。
  // `match: "exact"` 与裁决侧全等匹配对应（ZCode `matchesRuleContent` 的
  // 无通配分支）：规则存的是本次调用主体，不能被前缀/通配误命中。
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

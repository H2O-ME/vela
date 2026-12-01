import { useEffect, useMemo, useState } from "react";
import type { AgentSummary } from "@vela/shared";
import { useVelaServices } from "../../store/StoreProvider.js";
import type { ToolPresentationCapabilities } from "./toolPresentationCapabilities.js";

/**
 * 构造工具行展示能力（照 ZCode `SessionPane.tsx` 的
 * `createAgentPresentationCapabilities` + `useSubagents` 同职责）。
 *
 * 修复原因：ZCode 的 Agent 工具行按配置色给头像与身份名着色（内置 Explore 是
 * cyan → 青绿），Vela 之前只按名字散列，内置 Explore 会散成紫色，与 ZCode
 * 的可见呈现不一致。这里从 `subagentsService.list` 取运行期清单，按 name/id
 * 匹配返回 `AgentColor`，交给 `ToolPresentationCapabilitiesProvider` 注入。
 *
 * 清单为空或请求失败时返回空能力，工具行自然回退到名字散列——与 ZCode
 * 「未配置颜色时按名字取 workflow 色」的兜底一致。
 */
export function useAgentPresentationCapabilities(
  workspacePath: string | null,
): ToolPresentationCapabilities {
  const services = useVelaServices();
  const [agents, setAgents] = useState<readonly AgentSummary[]>([]);

  useEffect(() => {
    if (!workspacePath) {
      setAgents([]);
      return;
    }
    let active = true;
    services.subagentsService
      .list({ workspacePath })
      .then((result) => {
        if (active) setAgents(result.agents);
      })
      .catch(() => {
        // 清单加载失败不阻断工具行渲染，回退到名字散列色。
        if (active) setAgents([]);
      });
    return () => {
      active = false;
    };
  }, [services, workspacePath]);

  return useMemo<ToolPresentationCapabilities>(
    () => ({
      agentColor: (name: string) => {
        const key = name.trim().toLowerCase();
        return agents.find(
          (agent) =>
            agent.name.trim().toLowerCase() === key ||
            agent.id.trim().toLowerCase() === key,
        )?.color;
      },
    }),
    [agents],
  );
}

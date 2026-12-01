import type { ReactNode } from "react";
import { ToolPresentationCapabilitiesProvider } from "./toolPresentationCapabilities.js";
import { useAgentPresentationCapabilities } from "./useAgentPresentationCapabilities.js";

/**
 * 工具行展示能力的装配组件（照 ZCode SessionPane 内联的 capabilities 注入）。
 * 把 hook 调用收在这里，Workbench 只需包裹一层，避免在主组件里堆装配细节。
 */
export function AgentPresentationProvider({
  workspacePath,
  children,
}: {
  workspacePath: string | null;
  children: ReactNode;
}) {
  const capabilities = useAgentPresentationCapabilities(workspacePath);
  return (
    <ToolPresentationCapabilitiesProvider value={capabilities}>
      {children}
    </ToolPresentationCapabilitiesProvider>
  );
}

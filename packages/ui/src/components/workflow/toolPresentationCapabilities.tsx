import { createContext, useContext, type ReactNode } from "react";
import type { AgentColor } from "@vela/shared";

/**
 * 工具行展示能力（照 ZCode `ToolCallBlocks/presentationCapabilities.tsx` 移植）。
 *
 * ZCode 在 `SessionPane` 里用 `useSubagents()` 算出 `agentColor(name)`，再通过
 * 这个 Context 注入整棵工具行树，`agent.tsx` 用它给身份名/头像取配置色。
 * Vela 用同一条链路：Workbench 层加载 subagents 清单并注入，工具行按需读取，
 * 避免沿 ConversationTimeline → ConversationRows → 工具行层层透传回调。
 */
export interface ToolPresentationCapabilities {
  agentColor?: (name: string) => AgentColor | undefined;
}

const EMPTY_CAPABILITIES: ToolPresentationCapabilities = {};
const Context = createContext<ToolPresentationCapabilities>(EMPTY_CAPABILITIES);

export function ToolPresentationCapabilitiesProvider({
  value,
  children,
}: {
  value: ToolPresentationCapabilities;
  children: ReactNode;
}) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useToolPresentationCapabilities() {
  return useContext(Context);
}

import type { ModelProvider } from "@vela/agent-core";
import { createModelProvider } from "./providers.js";

export * from "./providers.js";
export * from "./model-discovery.js";
export * from "./messages.js";
export * from "./retry.js";
export * from "./stream-retry.js";

/**
 * 内置 Provider 预设。
 *
 * 只放"用户只需填密钥"的常见项；其余走 openai-compatible 自定义。
 * 与 ZCode 一致：默认模型清单是静态的，用户可以在设置里改，
 * 不做运行时探测——否则每次启动都要发一次可能失败的网络请求。
 */
export interface ProviderPreset {
  id: string;
  name: string;
  kind: "openai-compatible" | "anthropic";
  baseUrl: string | null;
  models: Array<{
    id: string;
    name: string;
    contextWindow: number | null;
    supportsTools: boolean;
  }>;
}

export const providerPresets: readonly ProviderPreset[] = [
  {
    id: "openai",
    name: "OpenAI",
    kind: "openai-compatible",
    baseUrl: null,
    models: [
      { id: "gpt-5", name: "GPT-5", contextWindow: null, supportsTools: true },
      {
        id: "gpt-5-mini",
        name: "GPT-5 Mini",
        contextWindow: null,
        supportsTools: true,
      },
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    kind: "anthropic",
    baseUrl: null,
    models: [
      {
        id: "claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        contextWindow: null,
        supportsTools: true,
      },
      {
        id: "claude-opus-4-1",
        name: "Claude Opus 4.1",
        contextWindow: null,
        supportsTools: true,
      },
    ],
  },
];

export type ModelProviderFactory = (input: {
  providerId: string;
  modelId: string;
  baseUrl: string | null;
  apiKey: string | null;
  kind: string;
  /** 推理档位（ZCode `ModelSelection.options.reasoningLevel`）。 */
  reasoningLevel?: string;
}) => ModelProvider;

export const createProvider: ModelProviderFactory = createModelProvider;

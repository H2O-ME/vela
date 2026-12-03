import assert from "node:assert/strict";
import { test } from "node:test";
import { providerViewSchema } from "@vela/shared";
import { pickDefaultModel, rememberPreferredModel } from "../src/lib/providerSelection.js";

test("a fresh draft remembers the verified model; stale preferences fall back to an enabled model", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) },
  } });
  try {
    const provider = providerViewSchema.parse({
      id: "cloud", kind: "openai-compatible", name: "Cloud", isBuiltin: false, enabled: true,
      hasApiKey: true, baseUrl: null, models: ["old", "verified"].map((id) => ({
        id, name: id, contextWindow: null, supportsTools: true,
      })),
    });
    const older = { providerId: provider.id, modelId: "old" };
    const chosen = { providerId: provider.id, modelId: "verified" };
    assert.deepEqual(pickDefaultModel([provider]), older);
    rememberPreferredModel(chosen);
    assert.deepEqual(pickDefaultModel([provider], null, older), chosen);
    assert.deepEqual(pickDefaultModel([provider], older), older);
    const retired = { ...provider, models: provider.models.map((m) => ({ ...m, enabled: m.id !== "verified" })) };
    assert.deepEqual(pickDefaultModel([retired], chosen), older);
    assert.equal(pickDefaultModel([{ ...provider, enabled: false }], chosen), null);
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("默认模型补最高档位（ZCode completeNewModelSelection 同语义）", () => {
  const withLevels = providerViewSchema.parse({
    id: "cloud",
    kind: "openai-compatible",
    name: "Cloud",
    isBuiltin: false,
    enabled: true,
    hasApiKey: true,
    baseUrl: null,
    models: [
      {
        id: "pro",
        name: "pro",
        contextWindow: null,
        supportsTools: true,
        thoughtLevels: ["low", "medium", "max"],
      },
      // 未声明档位的模型：不能凭空补一个档位。
      { id: "plain", name: "plain", contextWindow: null, supportsTools: true },
    ],
  });
  assert.deepEqual(pickDefaultModel([withLevels]), {
    providerId: "cloud",
    modelId: "pro",
    options: { reasoningLevel: "max" },
  });
  // 已显式选择且合法：原样保留，不覆盖用户的档位。
  assert.deepEqual(
    pickDefaultModel([withLevels], {
      providerId: "cloud",
      modelId: "pro",
      options: { reasoningLevel: "low" },
    }),
    { providerId: "cloud", modelId: "pro", options: { reasoningLevel: "low" } },
  );
  // 档位失效（模型改名/目录变化）：补回最高档而不是带着脏值进入会话。
  assert.deepEqual(
    pickDefaultModel([withLevels], {
      providerId: "cloud",
      modelId: "pro",
      options: { reasoningLevel: "ultra" },
    }),
    { providerId: "cloud", modelId: "pro", options: { reasoningLevel: "max" } },
  );
  // 只有无档位模型可用时保持原样。
  const plainOnly = {
    ...withLevels,
    models: withLevels.models.map((m) => ({ ...m, enabled: m.id === "plain" })),
  };
  assert.deepEqual(pickDefaultModel([plainOnly]), {
    providerId: "cloud",
    modelId: "plain",
  });
});

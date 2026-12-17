import assert from "node:assert/strict";
import { test } from "node:test";
import { providerViewSchema } from "@vela/shared";
import { pickDefaultModel, resolveComposerModel } from "../src/lib/providerSelection.js";

test("同一份模型信息驱动已有会话、草稿、菜单和工具栏的推理档位", () => {
  const provider = providerViewSchema.parse({
    id: "gateway", kind: "openai-compatible", name: "Gateway", enabled: true,
    hasApiKey: true, isBuiltin: false, baseUrl: null,
    models: [
      { id: "fixed", name: "Fixed", contextWindow: null, supportsTools: true, remote: { thoughtLevels: ["high"] } },
      { id: "multi", name: "Multi", contextWindow: null, supportsTools: true, thoughtLevels: ["low", "high"] },
      { id: "disabled", name: "Disabled", contextWindow: null, supportsTools: true, enabled: false, thoughtLevels: ["high"] },
    ],
  });
  const fixed = { providerId: provider.id, modelId: "fixed" };
  const multi = { ...fixed, modelId: "multi" };
  const legacy = resolveComposerModel([provider], { model: fixed }, multi);
  assert.equal(legacy.thoughtLabel, "高");
  assert.equal(legacy.thought?.options.length, 1);
  assert.equal(legacy.selection?.options, undefined);
  assert.equal(resolveComposerModel([provider], { model: multi }).thoughtLabel, "默认");
  assert.equal(resolveComposerModel([provider], null, multi).thoughtLabel, "高");
  assert.equal(resolveComposerModel([provider], { model: { ...multi, options: { reasoningLevel: "low" } } }).thoughtLabel, "低");
  const retired = resolveComposerModel([provider], null, { ...fixed, modelId: "disabled" }, multi);
  assert.equal(retired.selection?.modelId, "disabled");
  assert.equal(retired.available, false);
  assert.equal(retired.thought, null);
  assert.equal(resolveComposerModel([provider], { model: null }, multi).selection, null);
});

test("a fresh draft remembers the verified model; stale preferences fall back to an enabled model", () => {
  // 首选模型由 Host 持久化（审计 A2）后经 store 传入 preferred 参数，
  // 不再自持 localStorage；顺序仍是 草稿 > 首选 > 继承 > 首个可用。
  const provider = providerViewSchema.parse({
    id: "cloud", kind: "openai-compatible", name: "Cloud", isBuiltin: false, enabled: true,
    hasApiKey: true, baseUrl: null, models: ["old", "verified"].map((id) => ({
      id, name: id, contextWindow: null, supportsTools: true,
    })),
  });
  const older = { providerId: provider.id, modelId: "old" };
  const chosen = { providerId: provider.id, modelId: "verified" };
  assert.deepEqual(pickDefaultModel([provider]), older);
  assert.deepEqual(pickDefaultModel([provider], null, older, chosen), chosen);
  assert.deepEqual(pickDefaultModel([provider], older, null, chosen), older);
  const retired = { ...provider, models: provider.models.map((m) => ({ ...m, enabled: m.id !== "verified" })) };
  assert.deepEqual(pickDefaultModel([retired], chosen), older);
  assert.equal(pickDefaultModel([{ ...provider, enabled: false }], chosen), null);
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

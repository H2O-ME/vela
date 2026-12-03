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

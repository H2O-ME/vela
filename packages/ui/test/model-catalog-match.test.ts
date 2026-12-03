import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelCatalogEntry } from "@vela/shared";
import { resolveCatalogEntry } from "../src/lib/modelCatalogMatch.js";

/**
 * 跨 provider 同名 modelId 的目录消歧（Vela 特有；ZCode 靠 Registry 归属解析）。
 *
 * 重点钉住：同一 modelId 出现在多个目录 provider 时，按当前 Provider 的
 * id/kind/name 命中对应条目，而不是因为"不唯一"整体放弃推荐。
 */

const entry = (providerId: string, modelId: string): ModelCatalogEntry => ({
  providerId,
  modelId,
  name: modelId,
});

const catalog: ModelCatalogEntry[] = [
  entry("openai", "gpt-4o"),
  entry("azure", "gpt-4o"),
  entry("openrouter", "openai/gpt-4o"),
  entry("anthropic", "claude-sonnet-4"),
];

test("按 provider id 精确命中目录条目", () => {
  assert.equal(
    resolveCatalogEntry({ catalog, modelId: "gpt-4o", providerId: "azure" })
      ?.providerId,
    "azure",
  );
});

test("provider id 不命中时按 kind / 展示名兜底", () => {
  // 用户自定义 id "my-anthropic"，但 kind 是 anthropic。
  assert.equal(
    resolveCatalogEntry({
      catalog,
      modelId: "claude-sonnet-4",
      providerId: "my-anthropic",
      providerKind: "anthropic",
    })?.providerId,
    "anthropic",
  );
  // kind 也不命中（openai-compatible 不是目录 id），走展示名。
  assert.equal(
    resolveCatalogEntry({
      catalog,
      modelId: "gpt-4o",
      providerId: "my-openai",
      providerKind: "openai-compatible",
      providerName: "OpenAI",
    })?.providerId,
    "openai",
  );
});

test("无身份线索且不唯一：不给推荐（不猜）", () => {
  assert.equal(resolveCatalogEntry({ catalog, modelId: "gpt-4o" }), undefined);
});

test("全局唯一 modelId 无需身份也能命中", () => {
  assert.equal(
    resolveCatalogEntry({ catalog, modelId: "claude-sonnet-4" })?.providerId,
    "anthropic",
  );
});

test("大小写与空白归一后匹配", () => {
  assert.equal(
    resolveCatalogEntry({
      catalog,
      modelId: " GPT-4O ",
      providerId: "Azure",
    })?.providerId,
    "azure",
  );
});

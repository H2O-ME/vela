import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openDatabase } from "@vela/db";
import { discoverProviderModels } from "@vela/provider";
import { ProviderRepository, ProviderService, SecretBox } from "@vela/services/node";
import { contextWindowSource, effectiveModel } from "@vela/shared";

async function setup(ctx: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "vela-discovery-"));
  const db = await openDatabase(join(dir, "test.sqlite"));
  ctx.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const repo = new ProviderRepository(db.sqlite, new SecretBox(randomBytes(32)));
  const service = new ProviderService(repo);
  const saved = await service.upsert({
    name: "gateway", kind: "openai-compatible", apiKey: randomUUID(), baseUrl: "https://example.invalid/v1",
    models: [
      { id: "manual", name: "Manual", enabled: false, supportsTools: true, contextWindow: 16_000 },
      { id: "active", name: "Preferred", enabled: true, supportsTools: true, contextWindow: null, thoughtLevels: [] },
    ],
  });
  return { repo, service, saved };
}

test("OpenAI 列表分页合并，只补缺失字段、保留顺序与开关，手动值可恢复自动", async (ctx) => {
  const { repo, service, saved } = await setup(ctx);
  const providerId = saved.id;
  const query = { providerId };
  repo.applyCatalog([{ providerId, modelId: "active", name: "A", contextWindow: 90_000, maxOutputTokens: 4096, reasoningLevels: ["high"] }]);
  const urls: string[] = [];
  ctx.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    urls.push(url);
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${repo.readSecret(providerId)}`);
    return Response.json(urls.length === 1 ? {
      data: [{ id: "active", context_length: 64_000 }, { id: "manual", context_window: 32_000 }],
      has_more: true, last_id: "manual",
    } : { data: [{ id: "active" }, { id: "new", name: "New model" }, { id: "" }] });
  });
  const results = await Promise.all([service.discoverModels(query), service.discoverModels(query)]);
  assert.deepEqual(results[0], { count: 3, status: "ready" });
  await service.discoverModels(query);
  assert.deepEqual(urls, ["https://example.invalid/v1/models", "https://example.invalid/v1/models?after=manual"]);
  const [view] = await service.list();
  assert.deepEqual(view!.models.map((m) => [m.id, m.enabled]), [["manual", false], ["active", true], ["new", false]]);
  assert.equal(view!.models[1]!.name, "Preferred");
  assert.deepEqual(effectiveModel(view!.models[1]!).thoughtLevels, []);
  assert.equal(contextWindowSource(view!.models[0]!), "manual");
  assert.equal(repo.findModel(providerId, "manual")!.contextWindow, 16_000);
  assert.deepEqual(repo.resolveModelLimits(providerId, "active"), { contextWindow: 64_000, maxOutputTokens: 4096, windowSource: "provider" });
  await service.upsert({ id: providerId, name: saved.name, kind: saved.kind, models: view!.models.map((model) => ({ ...model, contextWindow: null })) });
  assert.equal(repo.findModel(providerId, "manual")!.contextWindow, 32_000);
  repo.applyCatalog([]);
  assert.equal(repo.findModel(providerId, "active")!.maxOutputTokens, undefined);
});

test("Anthropic 使用协议游标，单一地址，不向其他来源跟随请求", async () => {
  const apiKey = randomUUID();
  const calls: string[] = [];
  const result = await discoverProviderModels({ kind: "anthropic", baseUrl: "https://example.invalid", apiKey }, async (url, init) => {
    calls.push(String(url));
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("x-api-key"), apiKey);
    assert.ok(headers.get("anthropic-version"));
    assert.equal(headers.has("authorization"), false);
    return Response.json({ data: [{ id: "a", display_name: "Display" }], last_id: "a", has_more: calls.length === 1 });
  });
  assert.deepEqual(calls, ["https://example.invalid/v1/models", "https://example.invalid/v1/models?after_id=a"]);
  assert.deepEqual(result.models, [{ id: "a", name: "Display", capabilities: {} }]);
});

test("空结果、断网、认证失败和不支持列表均保留旧配置", async (ctx) => {
  const { service, saved } = await setup(ctx);
  const responses = [Response.json({ data: [] }), new Response(null, { status: 401 }), new Response(null, { status: 404 })];
  ctx.mock.method(globalThis, "fetch", async () => {
    if (!responses.length) throw new Error("offline");
    return responses.shift();
  });
  for (const status of ["empty", "authentication", "unsupported", "unavailable"]) {
    assert.equal((await service.discoverModels({ providerId: saved.id })).status, status);
    assert.deepEqual(await service.list(), [saved]);
  }
});

test("发现期间修改或移除供应商，迟到响应不写入", async (ctx) => {
  const { service, saved } = await setup(ctx);
  let gate = Promise.withResolvers<Response>();
  ctx.mock.method(globalThis, "fetch", () => gate.promise);
  for (const remove of [false, true]) {
    const running = service.discoverModels({ providerId: saved.id });
    if (remove) await service.remove({ providerId: saved.id });
    else await service.upsert({ id: saved.id, name: saved.name, kind: saved.kind, models: [] });
    gate.resolve(Response.json({ data: [{ id: "old" }] }));
    assert.equal((await running).status, "changed");
    const providers = await service.list();
    assert.equal(providers.length, remove ? 0 : 1);
    assert.equal(providers[0]?.models.length ?? 0, 0);
    gate = Promise.withResolvers<Response>();
  }
});

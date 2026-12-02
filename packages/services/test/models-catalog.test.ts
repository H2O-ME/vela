import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createModelsCatalogService,
  parseCatalog,
} from "../src/models-catalog/service.js";

/**
 * 模型能力目录（models.dev 快照）解析与缓存测试。
 * 用注入的 fetchFn 模拟响应，不发真实网络请求。
 */
test("parseCatalog：effort 档位映射为 reasoningLevels，忽略 toggle", () => {
  const raw = JSON.stringify({
    openai: {
      id: "openai",
      models: {
        "gpt-5": {
          name: "GPT-5",
          reasoning: true,
          reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["low", "high"] }],
          limit: { context: 200000, output: 128000 },
        },
        "no-reason": { name: "Legacy", reasoning: false, reasoning_options: [] },
      },
    },
  });
  const entries = parseCatalog(raw);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0]?.reasoningLevels, ["low", "high"]);
  assert.equal(entries[0]?.contextWindow, 200000);
  assert.equal(entries[0]?.maxOutputTokens, 128000);
  assert.equal(entries[0]?.name, "GPT-5");
  assert.equal(entries[1]?.reasoningLevels, undefined);
});

test("list：首次拉取后缓存，二次调用不再请求", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-catalog-test-"));
  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    return new Response(
      JSON.stringify({ p: { models: { m: { name: "M", reasoning_options: [{ type: "effort", values: ["high"] }] } } } }),
      { status: 200 },
    );
  }) as typeof fetch;
  const service = createModelsCatalogService({
    cacheFilePath: join(dir, "catalog.json"),
    fetchFn,
  });
  const first = await service.list();
  assert.equal(first.status, "ready");
  assert.equal(first.entries.length, 1);
  assert.equal(calls, 1);
  const second = await service.list();
  assert.equal(second.status, "ready");
  assert.equal(calls, 1);
  assert.ok(readFileSync(join(dir, "catalog.json"), "utf8").length > 0);
  rmSync(dir, { recursive: true, force: true });
});

test("refresh：强制重新拉取", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-catalog-test-"));
  let calls = 0;
  const fetchFn = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ p: { models: {} } }), { status: 200 });
  }) as typeof fetch;
  const service = createModelsCatalogService({
    cacheFilePath: join(dir, "catalog.json"),
    fetchFn,
  });
  await service.list();
  await service.refresh();
  assert.equal(calls, 2);
  rmSync(dir, { recursive: true, force: true });
});

test("list：拉取失败且无缓存时降级 unavailable + 空表", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vela-catalog-test-"));
  const fetchFn = (async () => new Response("boom", { status: 500 })) as typeof fetch;
  const service = createModelsCatalogService({
    cacheFilePath: join(dir, "catalog.json"),
    fetchFn,
  });
  const state = await service.list();
  assert.equal(state.status, "unavailable");
  assert.deepEqual(state.entries, []);
  assert.equal(state.fetchedAt, null);
  rmSync(dir, { recursive: true, force: true });
});

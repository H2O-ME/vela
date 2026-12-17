import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ServiceAccess } from "@vela/client";
import * as original from "../src/store/StoreProvider.js";
import { setServiceAccess } from "../src/store/workbench.js";

test("热更新前后的 Provider 和消费者交叉挂载仍共享工作台与服务", async (t) => {
  t.after(() => setServiceAccess(null));
  const url = new URL("../src/store/StoreProvider.tsx?revision=2", import.meta.url);
  const updated: typeof original = await import(url.href);
  assert.notEqual(updated.StoreProvider, original.StoreProvider);
  const services = {} as ServiceAccess;
  for (const [provider, consumer] of [[original, updated], [updated, original]] as const) {
    function Reader() {
      const connected = consumer.useVelaStore((state) => state.connected);
      assert.equal(consumer.useVelaServices(), services);
      return String(connected);
    }
    const tree = createElement(provider.StoreProvider, { services, children: createElement(Reader) });
    assert.equal(renderToStaticMarkup(tree), "false");
  }
});

test("没有 Provider 的工作台组件仍会明确报错", () => {
  function Orphan() {
    return String(original.useVelaStore((state) => state.connected));
  }
  assert.throws(() => renderToStaticMarkup(createElement(Orphan)), /useVelaStore 必须在 StoreProvider 内使用/);
});

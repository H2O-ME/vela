import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { useComposerAttachmentsStore } from "../src/store/composerAttachmentsStore.js";

/**
 * 附件 staging 按 scope 分桶（审计 A4）：
 * - 两个 scope 的桶互不污染（切会话自动换桶，不串话）；
 * - patch/remove/clearSent 只作用于目标桶；
 * - clearSent 只清已发送引用，失败项保留。
 */

function item(
  localId: string,
  extra: Partial<Parameters<typeof Object.assign>[1]> = {},
) {
  return {
    localId,
    name: `${localId}.md`,
    mediaType: "text/markdown",
    sizeBytes: 12,
    kind: "text" as const,
    status: "ready" as const,
    ...extra,
  };
}

describe("composer attachments store scope isolation", () => {
  it("scopes do not leak into each other", () => {
    const store = useComposerAttachmentsStore.getState();
    store.setScopeItems("session:a", [item("a1")]);
    store.setScopeItems("draft:p1", [item("d1")]);

    const byScope = useComposerAttachmentsStore.getState().byScope;
    assert.deepEqual(byScope["session:a"]?.map((i) => i.localId), ["a1"]);
    assert.deepEqual(byScope["draft:p1"]?.map((i) => i.localId), ["d1"]);

    // patch 只动目标桶。
    store.patchItem("session:a", "a1", { status: "error", error: "boom" });
    const afterPatch = useComposerAttachmentsStore.getState().byScope;
    assert.equal(afterPatch["session:a"]?.[0]?.status, "error");
    assert.equal(afterPatch["draft:p1"]?.[0]?.status, "ready");
  });

  it("clearSent only removes sent refs and keeps failures", () => {
    const store = useComposerAttachmentsStore.getState();
    const sent = {
      id: "att_sent",
      name: "ok.md",
      mediaType: "text/markdown",
      sizeBytes: 3,
    } as never;
    store.setScopeItems("session:b", [
      item("b1", { ref: sent }),
      item("b2", { status: "error", error: "x" }),
    ]);
    store.clearSentInScope("session:b", [sent]);
    assert.deepEqual(
      useComposerAttachmentsStore.getState().byScope["session:b"]?.map((i) => i.localId),
      ["b2"],
    );
  });

  it("clearScope drops only that bucket", () => {
    const store = useComposerAttachmentsStore.getState();
    store.setScopeItems("session:c", [item("c1")]);
    store.clearScope("session:c");
    assert.equal(useComposerAttachmentsStore.getState().byScope["session:c"], undefined);
    // 其它桶不受影响。
    assert.ok(useComposerAttachmentsStore.getState().byScope["session:a"]);
  });
});

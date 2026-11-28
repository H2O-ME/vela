import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationFrame, ConversationRow } from "@vela/shared";
import { PROTOCOL_VERSION } from "@vela/shared";
import type { ServiceAccess } from "@vela/client";
import type { WorkbenchActions, WorkbenchState } from "../src/store/workbenchTypes.js";
import {
  SESSION_DATA_LAYER_KEEP_WARM_MS,
  acquireSession,
  attachSessionDataLayer,
  disposeSessionDataLayer,
  getSessionEntry,
  loadOlderSession,
  releaseSession,
} from "../src/store/sessionDataLayer.js";
import { EMPTY_CONTROL, EMPTY_META } from "../src/store/projection.js";
import { emptySessionUsage } from "@vela/shared";

/**
 * 会话切换（SessionDataLayer）的回归测试。
 *
 * 对齐 ZCode `v4/sessionDataLayer.ts` 的三条行为：
 * - 冷会话 acquire 后等待快照，超时/失败落在会话自己的状态里；
 * - 切走只释放引用，keep-warm 窗口内订阅与投影都保留，切回来不重新 listen；
 * - 超出窗口才真正 dispose，迟到帧不能再被接受。
 */

type FrameListener = (frame: ConversationFrame) => void;
type ErrorListener = (error: unknown) => void;

interface FakeSession {
  listeners: Set<FrameListener>;
  errors: Set<ErrorListener>;
  listens: number;
  disposes: number;
}

type RowsRangeFn = (query: {
  sessionId: string;
  beforeRowId: number;
  limit: number;
}) => Promise<{ rows: ConversationRow[]; atSeq: number; atRevision: number; atLogEpoch: string; hasMore: boolean }>;

function createFakeServices(rowsRange?: RowsRangeFn): {
  services: ServiceAccess;
  push(sessionId: string, frame: ConversationFrame): void;
  fail(sessionId: string, error: unknown): void;
  session(sessionId: string): FakeSession;
} {
  const sessions = new Map<string, FakeSession>();
  const session = (sessionId: string): FakeSession => {
    let entry = sessions.get(sessionId);
    if (!entry) {
      entry = { listeners: new Set(), errors: new Set(), listens: 0, disposes: 0 };
      sessions.set(sessionId, entry);
    }
    return entry;
  };

  const agentService = {
    onDynamicSessionEvent: ({ sessionId }: { sessionId: string }) => {
      const entry = session(sessionId);
      return (listener: FrameListener, onError?: ErrorListener) => {
        entry.listens += 1;
        entry.listeners.add(listener);
        if (onError) entry.errors.add(onError);
        return {
          dispose() {
            entry.disposes += 1;
            entry.listeners.delete(listener);
            if (onError) entry.errors.delete(onError);
          },
        };
      };
    },
  };

  const serviceObject: Record<string, unknown> = { agentService };
  if (rowsRange) serviceObject.sessionService = { rowsRange };

  return {
    services: serviceObject as unknown as ServiceAccess,
    push(sessionId, frame) {
      for (const listener of [...session(sessionId).listeners]) listener(frame);
    },
    fail(sessionId, error) {
      for (const listener of [...session(sessionId).errors]) listener(error);
    },
    session,
  };
}

function createStore(activeSessionId: string | null) {
  const state = {
    activeSessionId,
    sessionLoading: false,
    sessionLoadError: null,
    rows: [],
    totalCount: 0,
    firstRowId: null,
    control: EMPTY_CONTROL,
    meta: EMPTY_META,
    usage: emptySessionUsage(),
    pendingInteractions: [],
    revision: 0,
    seq: 0,
  };
  return {
    state,
    getState: () => state as unknown as WorkbenchState & WorkbenchActions,
    setState: (partial: Partial<WorkbenchState & WorkbenchActions>) => {
      Object.assign(state, partial);
    },
  };
}

function snapshotFrame(sessionId: string, seq: number, title: string): ConversationFrame {
  return {
    subscriptionId: sessionId,
    fromSeq: 0,
    toSeq: seq,
    payload: {
      kind: "snapshot",
      protocolVersion: PROTOCOL_VERSION,
      sessionId,
      logEpoch: "epoch",
      seq,
      revision: seq,
      control: EMPTY_CONTROL,
      meta: { title, titleSource: "default" },
      usage: emptySessionUsage(),
      pendingInteractions: [],
      rows: { window: [], totalCount: 0, firstRowId: null },
    },
  };
}

function metaDeltaFrame(sessionId: string, fromSeq: number, toSeq: number, title: string): ConversationFrame {
  return {
    subscriptionId: sessionId,
    fromSeq,
    toSeq,
    payload: {
      kind: "deltas",
      deltas: [
        {
          op: "state.updated",
          patch: { revision: toSeq, meta: { title, titleSource: "default" } },
        },
      ],
    },
  };
}

test("keep-warm: 切走保留订阅，窗口内切回来复用投影且不重新 listen", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  disposeSessionDataLayer();
  const store = createStore("s1");
  attachSessionDataLayer(store);
  const fake = createFakeServices();

  acquireSession(fake.services, "s1");
  fake.push("s1", snapshotFrame("s1", 1, "会话 A"));
  assert.equal(store.state.meta.title, "会话 A");
  assert.equal(store.state.sessionLoading, false);
  assert.equal(getSessionEntry("s1")?.status, "ready");

  // 切到 s2：s1 只是 release，订阅必须还在——ZCode 的 keep-warm。
  releaseSession("s1");
  store.setState({ activeSessionId: "s2" });
  acquireSession(fake.services, "s2");
  assert.equal(fake.session("s1").listens, 1);
  assert.equal(fake.session("s1").disposes, 0);

  // keep-warm 期间 A 的新帧仍然更新自己的投影，但不写当前会话。
  fake.push("s1", metaDeltaFrame("s1", 1, 2, "会话 A2"));
  assert.equal(store.state.meta.title, EMPTY_META.title);

  // 30s 内切回：直接命中缓存，不重新 listen、不回到 loading。
  t.mock.timers.tick(SESSION_DATA_LAYER_KEEP_WARM_MS - 1);
  store.setState({ activeSessionId: "s1" });
  const again = acquireSession(fake.services, "s1");
  assert.equal(fake.session("s1").listens, 1);
  assert.equal(again.hasSnapshot, true);
  assert.equal(store.state.meta.title, "会话 A2");
  assert.equal(store.state.sessionLoading, false);

  // 再次离开并越过 keep-warm 窗口：真正退订并丢弃投影。
  releaseSession("s1");
  store.setState({ activeSessionId: "s2" });
  t.mock.timers.tick(SESSION_DATA_LAYER_KEEP_WARM_MS);
  assert.equal(fake.session("s1").disposes, 1);
  assert.equal(getSessionEntry("s1"), null);

  disposeSessionDataLayer();
  t.mock.timers.reset();
});

test("seq 断档: 重订阅而不是补行，重订阅期间保留旧投影", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  disposeSessionDataLayer();
  const store = createStore("s1");
  attachSessionDataLayer(store);
  const fake = createFakeServices();

  acquireSession(fake.services, "s1");
  fake.push("s1", snapshotFrame("s1", 1, "会话 A"));
  assert.equal(store.state.meta.title, "会话 A");

  // fromSeq 与本地 seq 不连续：必须丢帧并重新 listen。
  fake.push("s1", metaDeltaFrame("s1", 2, 4, "断档帧"));
  assert.equal(fake.session("s1").listens, 2);
  assert.equal(fake.session("s1").disposes, 1);
  assert.equal(store.state.meta.title, "会话 A");
  assert.equal(store.state.sessionLoading, false);
  assert.equal(getSessionEntry("s1")?.status, "connecting");

  // 新快照到达后恢复 ready。
  fake.push("s1", snapshotFrame("s1", 4, "恢复"));
  assert.equal(store.state.meta.title, "恢复");
  assert.equal(getSessionEntry("s1")?.status, "ready");

  disposeSessionDataLayer();
  t.mock.timers.reset();
});

test("冷订阅: 超时与 listen 失败都会变成可重试的错误态", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  disposeSessionDataLayer();
  const first = createStore("s1");
  attachSessionDataLayer(first);
  const fake = createFakeServices();

  acquireSession(fake.services, "s1");
  t.mock.timers.tick(10_000);
  assert.equal(first.state.sessionLoading, false);
  assert.equal(first.state.sessionLoadError, "会话加载超时，请重试。");
  assert.equal(getSessionEntry("s1")?.status, "error");

  disposeSessionDataLayer();
  const second = createStore("s2");
  attachSessionDataLayer(second);
  acquireSession(fake.services, "s2");
  fake.fail("s2", new Error("session.not-found"));
  assert.equal(second.state.sessionLoadError, "任务不存在或已被删除。");
  assert.equal(getSessionEntry("s2")?.status, "error");

  disposeSessionDataLayer();
  t.mock.timers.reset();
});

// ---------------------------------------------------------------------------
// loadOlder（ZCode `conversationProjectionStore.loadOlder` 的宿主化改写）
// ---------------------------------------------------------------------------

function userInputRow(rowId: number): ConversationRow {
  return {
    rowId,
    turnId: "turn_1",
    createdAt: 1,
    kind: "userInput",
    text: `消息 ${rowId}`,
  };
}

/** 尾窗快照：window + firstRowId（firstRowId < window 首行 = 还有更早历史）。 */
function historySnapshotFrame(
  sessionId: string,
  seq: number,
  window: ConversationRow[],
  firstRowId: number,
): ConversationFrame {
  const frame = snapshotFrame(sessionId, seq, "会话");
  if (frame.payload.kind !== "snapshot") throw new Error("unreachable");
  frame.payload.rows = { window, totalCount: 100, firstRowId };
  return frame;
}

function rowRemovedFrame(
  sessionId: string,
  fromSeq: number,
  toSeq: number,
  fromRowId: number,
): ConversationFrame {
  return {
    subscriptionId: sessionId,
    fromSeq,
    toSeq,
    payload: {
      kind: "deltas",
      deltas: [{ op: "row.removed", fromRowId }],
    },
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

test("loadOlder: 拉到更早历史按 rowId 前插，单飞且 loadingOlder 生命周期正确", async () => {
  disposeSessionDataLayer();
  const store = createStore("s1");
  attachSessionDataLayer(store);
  const gate = deferred<{
    rows: ConversationRow[];
    atSeq: number;
    atRevision: number;
    atLogEpoch: string;
    hasMore: boolean;
  }>();
  let calls = 0;
  const fake = createFakeServices(() => {
    calls += 1;
    return gate.promise;
  });

  acquireSession(fake.services, "s1");
  fake.push("s1", historySnapshotFrame("s1", 2, [userInputRow(60), userInputRow(61)], 1));
  assert.equal(store.state.rows.length, 2);

  loadOlderSession(fake.services, "s1");
  loadOlderSession(fake.services, "s1");
  // 在途期间重复调用 no-op（单飞），loadingOlder 已同步进 workbench。
  assert.equal(calls, 1);
  assert.equal(store.state.loadingOlder, true);

  gate.resolve({
    rows: [userInputRow(1), userInputRow(2), userInputRow(60)],
    atSeq: 2,
    atRevision: 2,
    atLogEpoch: "epoch",
    hasMore: false,
  });
  await flushMicrotasks();
  assert.equal(store.state.loadingOlder, false);
  // rowId=60 与窗口重叠：合并只收窗口首行之前的行。
  assert.deepEqual(store.state.rows.map((row) => row.rowId), [1, 2, 60, 61]);
  // firstRowId 是全序首行的权威标记，合并只扩窗口不改它。
  assert.equal(store.state.firstRowId, 1);
  assert.equal(getSessionEntry("s1")?.status, "ready");

  disposeSessionDataLayer();
});

test("loadOlder: atLogEpoch 与当前快照不同代则整体丢弃", async () => {
  disposeSessionDataLayer();
  const store = createStore("s1");
  attachSessionDataLayer(store);
  const fake = createFakeServices(() =>
    Promise.resolve({
      rows: [userInputRow(1), userInputRow(2)],
      atSeq: 2,
      atRevision: 2,
      atLogEpoch: "epoch-after-reset",
      hasMore: false,
    }),
  );

  acquireSession(fake.services, "s1");
  fake.push("s1", historySnapshotFrame("s1", 2, [userInputRow(60)], 1));

  loadOlderSession(fake.services, "s1");
  await flushMicrotasks();
  assert.equal(store.state.loadingOlder, false);
  assert.deepEqual(store.state.rows.map((row) => row.rowId), [60]);

  disposeSessionDataLayer();
});

test("loadOlder: 在途期间窗口首行变化则结果作废，不复活已移除的行", async () => {
  disposeSessionDataLayer();
  const store = createStore("s1");
  attachSessionDataLayer(store);
  const gate = deferred<{
    rows: ConversationRow[];
    atSeq: number;
    atRevision: number;
    atLogEpoch: string;
    hasMore: boolean;
  }>();
  const fake = createFakeServices(() => gate.promise);

  acquireSession(fake.services, "s1");
  fake.push("s1", historySnapshotFrame("s1", 2, [userInputRow(60)], 1));
  loadOlderSession(fake.services, "s1");

  // 在途期间权威侧截断了窗口首行及之后（row.removed）。
  fake.push("s1", rowRemovedFrame("s1", 2, 3, 60));
  gate.resolve({
    rows: [userInputRow(1), userInputRow(2)],
    atSeq: 3,
    atRevision: 3,
    atLogEpoch: "epoch",
    hasMore: false,
  });
  await flushMicrotasks();
  assert.equal(store.state.loadingOlder, false);
  // 游标已失效：旧结果不能把已移除的行拼回去。
  assert.deepEqual(store.state.rows, []);

  disposeSessionDataLayer();
});

test("loadOlder: rowsRange 失败不进错误态，保留内容等下次触发", async () => {
  disposeSessionDataLayer();
  const store = createStore("s1");
  attachSessionDataLayer(store);
  const fake = createFakeServices(() => Promise.reject(new Error("rows.range-failed")));

  acquireSession(fake.services, "s1");
  fake.push("s1", historySnapshotFrame("s1", 2, [userInputRow(60)], 1));

  loadOlderSession(fake.services, "s1");
  await flushMicrotasks();
  assert.equal(store.state.loadingOlder, false);
  assert.equal(getSessionEntry("s1")?.status, "ready");
  assert.equal(store.state.sessionLoadError, null);
  assert.deepEqual(store.state.rows.map((row) => row.rowId), [60]);

  disposeSessionDataLayer();
});
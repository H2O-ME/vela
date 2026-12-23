import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServiceAccess } from "@vela/client";
import {
  PROTOCOL_VERSION,
  type ConversationFrame,
  type Project,
  type ProjectSelection,
  type Session,
} from "@vela/shared";
import { EMPTY_CONTROL } from "../src/store/projection.js";
import { disposeSessionDataLayer, getSessionEntry } from "../src/store/sessionDataLayer.js";
import { setServiceAccess, useWorkbench } from "../src/store/workbench.js";

/**
 * 工作区切换回归（受控服务替身，不连真实 Host / 模型）。
 *
 * 逐条对应已批准的行为：
 * - 启动只恢复一次上次落位；无落位时按最近打开兜底，不选第一条历史会话；
 * - 在新任务页切工作区 / 点项目新建都进草稿，A→B→A 不自动跳历史任务；
 * - 目录刷新（loadProjects / loadSessions）不改变当前选择；
 * - 首发建行慢响应与快速切换：迟到回执不能覆盖后续选择；
 * - 当前会话被删除/归档：回收到本项目草稿，不跳下一历史任务；
 * - 落位记录只在导航完整落位后写入-host（以替身记录验证时序）。
 */

type FrameListener = (frame: ConversationFrame) => void;

function project(id: string, lastOpenedAt: number | null): Project {
  return {
    id,
    name: id,
    rootPath: `D:/tmp/${id}`,
    pinned: false,
    position: 0,
    createdAt: 0,
    updatedAt: 0,
    lastOpenedAt,
  } as Project;
}

function session(id: string, projectId: string, updatedAt = 0): Session {
  return {
    id,
    projectId,
    title: "",
    titleSource: "default",
    phase: "draft",
    sessionEnded: false,
    model: null,
    permissionMode: "build",
    archived: false,
    pinned: false,
    unreadAt: null,
    sessionKind: "interactive",
    parentSessionId: null,
    createdAt: updatedAt,
    updatedAt,
  } as unknown as Session;
}

function snapshotFrame(sessionId: string): ConversationFrame {
  return {
    subscriptionId: sessionId,
    fromSeq: 0,
    toSeq: 1,
    payload: {
      kind: "snapshot",
      protocolVersion: PROTOCOL_VERSION,
      sessionId,
      logEpoch: "epoch",
      seq: 1,
      revision: 1,
      control: EMPTY_CONTROL,
      meta: { title: "", titleSource: "default" },
      usage: { contextWindow: null, cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } },
      pendingInteractions: [],
      rows: { window: [], totalCount: 0, firstRowId: null },
    },
  } as ConversationFrame;
}

interface FakeHost {
  services: ServiceAccess;
  remembered: ProjectSelection[];
  opened: string[];
  listeners: Map<string, Set<FrameListener>>;
  deferNextCreate: { promise: Promise<Session>; resolve: (session: Session) => void } | null;
  deferNextOpen: { promise: Promise<void>; resolve: () => void } | null;
  dropSession: (sessionId: string) => void;
  deliverSnapshot: (sessionId: string) => void;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createFakeHost(opts: {
  projects: Project[];
  sessions: Session[];
  selection: ProjectSelection | null;
  autoDeliverSnapshot?: boolean;
}): FakeHost {
  const remembered: ProjectSelection[] = [];
  const opened: string[] = [];
  const listeners = new Map<string, Set<FrameListener>>();
  let sessionList = [...opts.sessions];
  let selection = opts.selection;
  let deferNextCreate: FakeHost["deferNextCreate"] = null;
  let deferNextOpen: FakeHost["deferNextOpen"] = null;

  const deliver = (sessionId: string) => {
    for (const listener of [...(listeners.get(sessionId) ?? [])]) {
      listener(snapshotFrame(sessionId));
    }
  };

  const services = {
    projectService: {
      async list() {
        return opts.projects;
      },
      async open(input: { projectId: string }) {
        opened.push(input.projectId);
        if (deferNextOpen) {
          const pending = deferNextOpen;
          deferNextOpen = null;
          await pending.promise;
        }
        const found = opts.projects.find((p) => p.id === input.projectId);
        if (!found) throw new Error("project.not-found");
        return found;
      },
      async getLastSelection() {
        return selection;
      },
      async rememberLastSelection(input: ProjectSelection) {
        remembered.push(input);
        selection = input;
        return input;
      },
      async add(input: { rootPath: string }) {
        return project("prj_new", null);
      },
      async update(input: { projectId: string }) {
        return opts.projects.find((p) => p.id === input.projectId)!;
      },
      async remove() {
        return { ok: true as const };
      },
      onDynamicProjectChanged: () => () => ({ dispose() {} }),
      async readPresentation(input: { projectId: string }) {
        const found = opts.projects.find((p) => p.id === input.projectId)!;
        return { workspacePath: found.rootPath, mode: "build" as const, slashCommands: [] };
      },
    },
    sessionService: {
      async list() {
        return sessionList;
      },
      async create(input: { projectId: string; model: Session["model"] }) {
        const created = { ...session(`ses_${input.projectId}_new`, input.projectId, Date.now()), model: input.model };
        sessionList = [created, ...sessionList];
        if (deferNextCreate) {
          const pending = deferNextCreate;
          deferNextCreate = null;
          await pending.promise;
        }
        return created;
      },
      async patch(input: { sessionId: string }) {
        return sessionList.find((s) => s.id === input.sessionId)!;
      },
      async remove(input: { sessionId: string }) {
        sessionList = sessionList.filter((s) => s.id !== input.sessionId);
        return { ok: true as const };
      },
      rows: async () => [],
      rowsRange: async () => ({ rows: [], atSeq: 0, atRevision: 0, atLogEpoch: "epoch", hasMore: false }),
      onDynamicSessionChanged: () => () => ({ dispose() {} }),
    },
    providerService: {
      async list() {
        return [];
      },
      async getPreferredModel() {
        return null;
      },
      async setPreferredModel() {
        return { ok: true as const };
      },
    },
    agentService: {
      onDynamicSessionEvent: ({ sessionId }: { sessionId: string }) => {
        return (listener: FrameListener) => {
          let set = listeners.get(sessionId);
          if (!set) {
            set = new Set();
            listeners.set(sessionId, set);
          }
          set.add(listener);
          if (opts.autoDeliverSnapshot !== false) queueMicrotask(() => deliver(sessionId));
          return {
            dispose() {
              set!.delete(listener);
            },
          };
        };
      },
      onDynamicApprovalInbox: () => () => ({ dispose() {} }),
    },
  } as unknown as ServiceAccess;

  return {
    services,
    remembered,
    opened,
    listeners,
    get deferNextCreate() {
      return deferNextCreate;
    },
    set deferNextCreate(value) {
      deferNextCreate = value;
    },
    get deferNextOpen() {
      return deferNextOpen;
    },
    set deferNextOpen(value) {
      deferNextOpen = value;
    },
    dropSession(sessionId: string) {
      sessionList = sessionList.filter((s) => s.id !== sessionId);
    },
    deliverSnapshot: deliver,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

function resetStore() {
  disposeSessionDataLayer();
  useWorkbench.setState({
    connected: true,
    directoryStatus: "loading",
    activeProjectId: null,
    activeSessionId: null,
    activeSessionByProject: {},
    projects: [],
    sessions: [],
    providersLoaded: true,
    providers: [],
    preferredModel: null,
    draftModel: null,
    draftPermissionMode: null,
    selectedApproval: null,
    displayedApproval: null,
    sessionLoading: false,
    sessionLoadError: null,
    queueEditing: null,
    errorMessage: null,
  });
}

test("启动恢复：无落位记录时按最近打开选工作区并落草稿，不跳历史会话", async (tctx) => {
  const host = createFakeHost({
    projects: [project("A", 100), project("B", 200)],
    sessions: [session("ses_a1", "A", 999), session("ses_b1", "B", 888)],
    selection: null,
  });
  setServiceAccess(host.services);
  resetStore();
  tctx.after(() => {
    disposeSessionDataLayer();
    setServiceAccess(null);
  });

  await useWorkbench.getState().loadProjects();
  // loadProjects 只刷新目录：此刻不应已有选择。
  assert.equal(useWorkbench.getState().activeProjectId, null);
  assert.equal(useWorkbench.getState().activeSessionId, null);

  await useWorkbench.getState().restoreInitialSelection();
  await flush();
  const state = useWorkbench.getState();
  assert.equal(state.activeProjectId, "B");
  assert.equal(state.activeSessionId, null);
  assert.deepEqual(host.remembered.at(-1), { projectId: "B", sessionId: null });

  // 只恢复一次：再次调用不应改动选择。
  await useWorkbench.getState().restoreInitialSelection();
  assert.equal(useWorkbench.getState().activeProjectId, "B");
});

test("启动恢复：落位为有效会话时恢复该会话；落位为草稿时恢复草稿", async (tctx) => {
  const host = createFakeHost({
    projects: [project("A", 100), project("B", 200)],
    sessions: [session("ses_a1", "A"), session("ses_b1", "B")],
    selection: { projectId: "A", sessionId: "ses_a1" },
  });
  setServiceAccess(host.services);
  resetStore();
  tctx.after(() => {
    disposeSessionDataLayer();
    setServiceAccess(null);
  });

  await useWorkbench.getState().loadProjects();
  await useWorkbench.getState().restoreInitialSelection();
  await flush();
  assert.equal(useWorkbench.getState().activeProjectId, "A");
  assert.equal(useWorkbench.getState().activeSessionId, "ses_a1");
  assert.deepEqual(host.remembered.at(-1), { projectId: "A", sessionId: "ses_a1" });
});

test("启动恢复：会话快照到达前不结束恢复，避免先挂空会话壳再填充", async (tctx) => {
  const host = createFakeHost({
    projects: [project("A", 100)],
    sessions: [session("ses_a1", "A")],
    selection: { projectId: "A", sessionId: "ses_a1" },
    autoDeliverSnapshot: false,
  });
  setServiceAccess(host.services);
  resetStore();
  tctx.after(() => {
    disposeSessionDataLayer();
    setServiceAccess(null);
  });

  await useWorkbench.getState().loadProjects();
  let restored = false;
  const restoring = useWorkbench.getState().restoreInitialSelection().then(() => {
    restored = true;
  });
  await flush();
  assert.equal(restored, false);
  assert.equal(useWorkbench.getState().activeSessionId, "ses_a1");
  host.deliverSnapshot("ses_a1");
  await restoring;
  assert.equal(restored, true);
});

test("新任务页切工作区进草稿，A→B→A 不自动跳历史会话；同项目重复选择是无操作", async (tctx) => {
  const host = createFakeHost({
    projects: [project("A", 100), project("B", 200)],
    sessions: [session("ses_a1", "A", 999), session("ses_b1", "B", 888)],
    selection: { projectId: "B", sessionId: null },
  });
  setServiceAccess(host.services);
  resetStore();
  tctx.after(() => {
    disposeSessionDataLayer();
    setServiceAccess(null);
  });

  await useWorkbench.getState().loadProjects();
  await useWorkbench.getState().restoreInitialSelection();
  assert.equal(useWorkbench.getState().activeProjectId, "B");
  assert.equal(useWorkbench.getState().activeSessionId, null);

  // 输入框菜单切换：B → A 只进草稿。
  await useWorkbench.getState().selectProject("A");
  await flush();
  assert.equal(useWorkbench.getState().activeProjectId, "A");
  assert.equal(useWorkbench.getState().activeSessionId, null);

  // 显式点击历史会话才进入。
  await useWorkbench.getState().selectSession("ses_a1");
  await flush();
  assert.equal(useWorkbench.getState().activeSessionId, "ses_a1");

  // 新建任务回草稿，桶位清掉。
  await useWorkbench.getState().startNewTask();
  await flush();
  assert.equal(useWorkbench.getState().activeSessionId, null);
  assert.equal(useWorkbench.getState().activeSessionByProject["A"], null);

  // A → B → A：全程草稿，不跳旧会话。
  await useWorkbench.getState().selectProject("B");
  await useWorkbench.getState().selectProject("A");
  await flush();
  assert.equal(useWorkbench.getState().activeProjectId, "A");
  assert.equal(useWorkbench.getState().activeSessionId, null);

  // 重复选择当前项目：不打断草稿、不重复开目录。
  const opensBefore = host.opened.length;
  await useWorkbench.getState().selectProject("A");
  assert.equal(host.opened.length, opensBefore);
  assert.equal(useWorkbench.getState().activeSessionId, null);
});

test("目录刷新不抢选择：草稿页加载会话/项目后仍在草稿页", async (tctx) => {
  const host = createFakeHost({
    projects: [project("A", 100), project("B", 200)],
    sessions: [session("ses_a1", "A", 999)],
    selection: { projectId: "A", sessionId: null },
  });
  setServiceAccess(host.services);
  resetStore();
  tctx.after(() => {
    disposeSessionDataLayer();
    setServiceAccess(null);
  });

  await useWorkbench.getState().loadProjects();
  await useWorkbench.getState().restoreInitialSelection();
  assert.equal(useWorkbench.getState().activeSessionId, null);

  await useWorkbench.getState().loadProjects();
  await useWorkbench.getState().loadSessions();
  await flush();
  assert.equal(useWorkbench.getState().activeProjectId, "A");
  assert.equal(useWorkbench.getState().activeSessionId, null);
});

test("快速切换：慢 open 的迟到草稿不能覆盖后一次选择", async (tctx) => {
  const host = createFakeHost({
    projects: [project("A", 100), project("B", 200), project("C", 300)],
    sessions: [],
    selection: { projectId: "A", sessionId: null },
  });
  setServiceAccess(host.services);
  resetStore();
  tctx.after(() => {
    disposeSessionDataLayer();
    setServiceAccess(null);
  });

  await useWorkbench.getState().loadProjects();
  await useWorkbench.getState().restoreInitialSelection();
  assert.equal(useWorkbench.getState().activeProjectId, "A");

  const slow = deferred<void>();
  host.deferNextOpen = { promise: slow.promise, resolve: () => slow.resolve(undefined) };
  const first = useWorkbench.getState().startNewTask("B");
  await flush();

  // B 的 open 还没返回时用户已切到 C：C 先落位，B 的迟到结果必须被代次丢弃。
  await useWorkbench.getState().startNewTask("C");
  await flush();
  assert.equal(useWorkbench.getState().activeProjectId, "C");

  slow.resolve(undefined);
  await first;
  await flush();
  assert.equal(useWorkbench.getState().activeProjectId, "C");
  assert.equal(useWorkbench.getState().activeSessionId, null);
});

function useTestModel() {
  const model = { providerId: "fake", modelId: "chat", options: { reasoningLevel: "high" } };
  useWorkbench.setState({ providers: [{ id: "fake", name: "Fake", enabled: true, kind: "openai-compatible", baseUrl: null,
    hasApiKey: true, isBuiltin: false, models: [{ id: "chat", name: "chat", supportsTools: true, contextWindow: null,
      enabled: true, thoughtLevels: ["low", "high"] }] }], draftModel: model });
  return model;
}

for (const text of ["hello", "/goal 测试"]) {
  test(`新会话 ${text} 只提交一次并带上完整选择`, async (ctx) => {
    const host = createFakeHost({ projects: [project("A", 100)], sessions: [], selection: null });
    setServiceAccess(host.services);
    resetStore();
    ctx.after(() => { disposeSessionDataLayer(); setServiceAccess(null); });
    const sent: unknown[] = [];
    host.services.agentService.send = async (input) => { sent.push(input); return { ok: true }; };
    await useWorkbench.getState().loadProjects();
    await useWorkbench.getState().restoreInitialSelection();
    const modelSelection = useTestModel();
    assert.equal(await useWorkbench.getState().sendMessage(text), true);
    assert.deepEqual(sent, [{ sessionId: "ses_A_new", modelSelection, text }]);
    assert.equal(host.listeners.get("ses_A_new")?.size, 1);
    assert.equal(useWorkbench.getState().draftModel, null);
  });
}

test("选模写入未完成时提交等待最新选择，失败不投递，旧回执不覆盖新选择", async (ctx) => {
  const active = session("s1", "A");
  const host = createFakeHost({ projects: [project("A", 1)], sessions: [active], selection: null });
  setServiceAccess(host.services);
  resetStore();
  ctx.after(() => { disposeSessionDataLayer(); setServiceAccess(null); });
  const high = useTestModel();
  const low = { ...high, options: { reasoningLevel: "low" } };
  useWorkbench.setState({ activeProjectId: "A", activeSessionId: active.id, sessions: [{ ...active, model: high }] });
  const one = Promise.withResolvers<Session>();
  const two = Promise.withResolvers<Session>();
  const three = Promise.withResolvers<Session>();
  const pending = [one, two, three];
  const sent: unknown[] = [];
  host.services.sessionService.patch = () => pending.shift()!.promise;
  host.services.agentService.send = async (input) => { sent.push(input.modelSelection); return { ok: true }; };
  const first = useWorkbench.getState().chooseModel(high);
  const second = useWorkbench.getState().chooseModel(low);
  const sending = useWorkbench.getState().sendMessage("wait for model");
  assert.deepEqual(sent, []);
  two.resolve({ ...active, model: low });
  assert.equal(await second, true);
  assert.equal(await sending, true);
  one.resolve({ ...active, model: high });
  assert.equal(await first, false);
  assert.deepEqual(sent, [low]);
  assert.deepEqual(useWorkbench.getState().sessions[0]?.model, low);
  assert.deepEqual(useWorkbench.getState().preferredModel, low);
  const failure = useWorkbench.getState().chooseModel(high);
  const blocked = useWorkbench.getState().sendMessage("keep this");
  three.reject(new Error("model unavailable"));
  assert.equal(await failure, false);
  assert.equal(await blocked, false);
  assert.deepEqual(sent, [low]);
});

test("首发建行慢响应期间切走：迟到回执不能把人拉回新会话", async (tctx) => {
  const host = createFakeHost({
    projects: [project("A", 100), project("B", 200)],
    sessions: [],
    selection: { projectId: "A", sessionId: null },
  });
  setServiceAccess(host.services);
  resetStore();
  tctx.after(() => {
    disposeSessionDataLayer();
    setServiceAccess(null);
  });

  await useWorkbench.getState().loadProjects();
  await useWorkbench.getState().restoreInitialSelection();
  assert.equal(useWorkbench.getState().activeProjectId, "A");

  useTestModel();
  const slowCreate = deferred<Session>();
  host.deferNextCreate = {
    promise: slowCreate.promise,
    resolve: (value) => slowCreate.resolve(value),
  };
  const creating = useWorkbench.getState().createSession();
  await flush();

  await useWorkbench.getState().startNewTask("B");
  await flush();
  assert.equal(useWorkbench.getState().activeProjectId, "B");
  assert.equal(useWorkbench.getState().activeSessionId, null);

  slowCreate.resolve(session("ses_A_new", "A"));
  const createdId = await creating;
  await flush();
  assert.equal(createdId, null);
  assert.equal(useWorkbench.getState().activeProjectId, "B");
  assert.equal(useWorkbench.getState().activeSessionId, null);
});

test("当前会话被删除后目录刷新回收到本项目草稿，不跳下一历史任务", async (tctx) => {
  const host = createFakeHost({
    projects: [project("A", 100)],
    sessions: [session("ses_a1", "A", 999), session("ses_a2", "A", 111)],
    selection: { projectId: "A", sessionId: "ses_a1" },
  });
  setServiceAccess(host.services);
  resetStore();
  tctx.after(() => {
    disposeSessionDataLayer();
    setServiceAccess(null);
  });

  await useWorkbench.getState().loadProjects();
  await useWorkbench.getState().restoreInitialSelection();
  await flush();
  assert.equal(useWorkbench.getState().activeSessionId, "ses_a1");

  host.dropSession("ses_a1");
  await useWorkbench.getState().loadSessions();
  await flush();
  const state = useWorkbench.getState();
  assert.equal(state.activeProjectId, "A");
  assert.equal(state.activeSessionId, null);
  assert.equal(state.activeSessionByProject["A"], null);
  assert.equal(getSessionEntry("ses_a1"), null);
  assert.deepEqual(host.remembered.at(-1), { projectId: "A", sessionId: null });
});

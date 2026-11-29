import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ChannelClient,
  ProxyChannel,
  RpcPeer,
  createLoopbackPair,
  type IDisposable,
} from "@vela/rpc";
import { createHost } from "@vela/services/node";
import {
  IAgentService,
  IAppService,
  IProjectService,
  IProviderService,
  ISessionService,
  ITerminalService,
  IWorkflowService,
} from "@vela/services";
import type { ConversationFrame } from "@vela/shared";

/**
 * Host 端到端冒烟测试。
 *
 * 不启动 Electron、不连网络模型：验证的是
 * "JSON-RPC 信封 → 频道动词 → ServiceCollection → 服务 → SQLite"整条链路。
 *
 * 每个断言都对应一处曾经出现过或极易出现的接线错误：
 * 频道名两侧不一致、参数 schema 未生效、事件订阅泄漏、软删除漏过滤。
 */
const dir = mkdtempSync(join(tmpdir(), "vela-host-"));
const [clientTransport, hostTransport] = createLoopbackPair();

const host = await createHost(hostTransport, {
  userDataDir: dir,
  version: "0.0.0-test",
  platform: "test",
});

const peer = new RpcPeer(clientTransport);
const channels = new ChannelClient(peer);

// 客户端组装完全照 ZCode：descriptor 给频道名，ProxyChannel 给类型化服务对象。
const projectService = ProxyChannel.toService<IProjectService>(
  channels.getChannel(IProjectService.channelName),
);
const sessionService = ProxyChannel.toService<ISessionService>(
  channels.getChannel(ISessionService.channelName),
);
const agentService = ProxyChannel.toService<IAgentService>(
  channels.getChannel(IAgentService.channelName),
);
const providerService = ProxyChannel.toService<IProviderService>(
  channels.getChannel(IProviderService.channelName),
);
const terminalService = ProxyChannel.toService<ITerminalService>(
  channels.getChannel(ITerminalService.channelName),
);
const appService = ProxyChannel.toService<IAppService>(
  channels.getChannel(IAppService.channelName),
);
const workflowService = ProxyChannel.toService<IWorkflowService>(
  channels.getChannel(IWorkflowService.channelName),
);

const cleanups: IDisposable[] = [];

try {
  // 1. 初始状态
  assert.deepEqual(await projectService.list(), [], "no projects initially");
  assert.equal(
    (await providerService.list()).length,
    2,
    "seeded provider presets expected",
  );

  // 2. 无参数方法
  const info = await appService.info();
  assert.equal(info.version, "0.0.0-test");
  assert.equal(info.platform, "test");

  // 3. 创建项目
  const project = await projectService.add({
    rootPath: join(dir, "demo-project"),
  });
  assert.equal(project.rootPath, join(dir, "demo-project"));
  assert.equal((await projectService.list()).length, 1);

  // 4. 参数校验：缺少必填字段必须在边界被拒。
  //    这里绕过类型断言发送空对象，模拟被注入脚本发出的坏请求。
  await assert.rejects(
    () => (projectService.add as (input: unknown) => Promise<unknown>)({}),
    /invalid|Invalid/i,
    "schema validation must reject empty params",
  );

  // 5. 会话创建
  const session = await sessionService.create({ projectId: project.id });
  // 阶段模型照 ZCode：新会话是 draft，不是旧的 idle。
  assert.equal(session.phase, "draft");
  assert.equal(session.sessionEnded, false);
  assert.equal(session.titleSource, "default");
  assert.equal(
    (await sessionService.list({ projectId: project.id })).length,
    1,
  );
  assert.deepEqual(await sessionService.rows({ sessionId: session.id }), []);

  // 6. 事件通道：订阅后立刻收到 snapshot（走 rpc.listen，不是 notification）
  const frames: ConversationFrame[] = [];
  const subscription = agentService.onDynamicSessionEvent({
    sessionId: session.id,
  })((frame) => frames.push(frame));
  cleanups.push(subscription);

  await waitFor(() => frames.length > 0);
  const snapshot = frames[0];
  assert.ok(snapshot, "snapshot frame must arrive");
  assert.equal(snapshot.payload.kind, "snapshot");
  if (snapshot.payload.kind === "snapshot") {
    // 快照 A 区/B 区的形状是协议契约：字段缺一，客户端就不得不猜。
    assert.equal(snapshot.payload.protocolVersion, 1);
    assert.equal(snapshot.payload.control.phase, "draft");
    assert.equal(snapshot.payload.rows.totalCount, 0);
    assert.equal(snapshot.payload.rows.firstRowId, null);
    assert.deepEqual(snapshot.payload.pendingInteractions, []);
    assert.ok(snapshot.payload.logEpoch.length > 0);
  }

  // 7. 未配置模型时 send 必须同步失败，不能静默吞掉
  await assert.rejects(
    () => agentService.send({ sessionId: session.id, text: "hello" }),
    /model-not-configured/,
    "send without configured model must reject",
  );

  // 8. 退订后不再收到推送（验证 rpc.dispose 真的解掉了服务端订阅）
  subscription.dispose();
  const countAfterDispose = frames.length;
  await delay(50);
  assert.equal(frames.length, countAfterDispose, "no frames after unsubscribe");

  // 9. 终端生命周期
  const terminal = await terminalService.create({
    rootPath: project.rootPath,
    cols: 80,
    rows: 24,
  });
  assert.ok(terminal.terminalId.startsWith("term_"));
  await terminalService.dispose({ terminalId: terminal.terminalId });
  // 幂等：重复释放不应抛错
  await terminalService.dispose({ terminalId: terminal.terminalId });

  // 10. workflow 服务接线（expert 线）：空状态、参数校验、缺会话拒绝。
  //     不真正跑 run——子会话 turn 需要已配置模型，属于 workflow-service 测试的范围。
  assert.equal(
    await workflowService.status({}),
    null,
    "no workflow run initially",
  );
  assert.deepEqual(
    await workflowService.list({}),
    [],
    "workflow run list empty",
  );
  await assert.rejects(
    () => (workflowService.start as (input: unknown) => Promise<unknown>)({}),
    /invalid|Invalid/i,
    "workflow.start schema must reject empty params",
  );
  await assert.rejects(
    () => workflowService.start({ sessionId: "ses_missing", task: "x" }),
    /session\.not-found/,
    "workflow.start requires an existing parent session",
  );

  // 11. 项目软删除后不再出现在列表
  await projectService.remove({ projectId: project.id });
  assert.deepEqual(
    await projectService.list(),
    [],
    "soft-deleted project hidden",
  );

  console.log("HOST_SMOKE_OK");
} finally {
  for (const cleanup of cleanups) cleanup.dispose();
  channels.dispose();
  peer.dispose();
  host.dispose();
  rmSync(dir, { recursive: true, force: true });
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2000,
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await delay(10);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  IAttachmentService,
  IGitService,
  IMcpService,
  IProjectService,
  IProviderService,
  ISessionService,
  ISkillsService,
  ISubagentsService,
  ITerminalService,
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
// 保持 stdio 握手挂起，验证 MCP 的连接不阻断主窗口使用 Host，也能在退出时取消。
writeFileSync(join(dir, "mcp.json"), JSON.stringify({
  mcpServers: { slow: { type: "stdio", command: process.execPath, args: ["-e", "process.stdin.resume()"], timeoutMs: 15_000 } },
}));

const host = await createHost(hostTransport, {
  userDataDir: dir,
  homeDirectory: join(dir, "home"),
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
  const appChannel = channels.getChannel(IAppService.channelName);
  await assert.rejects(appChannel.call("notInPublicContract"), /Unknown service method/);
  const agentChannel = channels.getChannel(IAgentService.channelName);
  await assert.rejects(agentChannel.call("onDynamicApprovalInbox", {}), /Unknown service method/);
  const attachments = ProxyChannel.toService<IAttachmentService>(channels.getChannel(IAttachmentService.channelName));
  const note = await attachments.put({ name: "notes.md", mediaType: "", dataBase64: Buffer.from("临时文档").toString("base64") });
  assert.equal(note.mediaType, "text/plain");
  assert.equal(note.sizeBytes, Buffer.byteLength("临时文档"));
  const mcp = ProxyChannel.toService<IMcpService>(channels.getChannel(IMcpService.channelName));
  assert.equal((await mcp.list()).servers[0]?.status.kind, "connecting");

  // 3. 创建项目
  mkdirSync(join(dir, "demo-project"));
  const project = await projectService.add({
    rootPath: join(dir, "demo-project"),
  });
  assert.equal(project.rootPath, join(dir, "demo-project"));
  assert.equal((await projectService.list()).length, 1);
  const git = ProxyChannel.toService<IGitService>(channels.getChannel(IGitService.channelName));
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = project.rootPath;
    await assert.rejects(git.status({ rootPath: project.rootPath }), /未找到 Git/);
    if (process.platform === "win32") {
      await assert.rejects(terminalService.create({ rootPath: project.rootPath, cols: 80, rows: 24 }), /powershell\.exe|终端启动失败/i);
    }
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  }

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
  await assert.rejects(
    terminalService.create({ rootPath: join(dir, "missing"), cols: 80, rows: 24 }),
    /工作目录/,
  );
  const [tabTransport, tabHostTransport] = createLoopbackPair();
  host.attachTransport(tabHostTransport);
  const tabPeer = new RpcPeer(tabTransport);
  const tabChannels = new ChannelClient(tabPeer);
  cleanups.push(tabChannels, tabPeer);
  const tabTerminal = ProxyChannel.toService<ITerminalService>(tabChannels.getChannel(ITerminalService.channelName));
  const terminal = await tabTerminal.create({
    rootPath: project.rootPath,
    cols: 80,
    rows: 24,
  });
  assert.ok(terminal.terminalId.startsWith("term_"));
  let terminalOutput = "";
  cleanups.push(tabTerminal.onDynamicTerminalData({ terminalId: terminal.terminalId })(
    ({ data }) => { terminalOutput += data; },
  ));
  const command = process.platform === "win32"
    ? "Write-Output ('VELA_' + 'PTY_OK=' + $PID)\r" : "printf 'VELA_%s=%s\\n' PTY_OK $$\n";
  await tabTerminal.write({ terminalId: terminal.terminalId, data: command });
  const marker = /VELA_PTY_OK=(\d+)/;
  await waitFor(() => marker.test(terminalOutput), 8_000);
  const shellPid = Number(marker.exec(terminalOutput)![1]);
  // 模拟 renderer 直接掉线，无法再显式调用终端 dispose。Host 仍服务第一个窗口。
  tabPeer.dispose();
  await waitFor(() => {
    try {
      process.kill(shellPid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  }, 8_000);

  // 10. 变更类方法的返回值必须能通过结果 schema。
  //
  // 回归用例（用户报过"设置页一改开关就报错"）：Vela 在频道边界对**结果**也做
  // schema 校验（ZCode 没有这一层），所以契约里声明 `Promise<void>` 的方法会让
  // `okResult.parse(undefined)` 抛 `expected object, received undefined`。
  // 服务端统一返回 `{ ok: true }`，这里直接把这条规则钉住。
  const subagentsService = ProxyChannel.toService<ISubagentsService>(
    channels.getChannel(ISubagentsService.channelName),
  );
  const skillsService = ProxyChannel.toService<ISkillsService>(
    channels.getChannel(ISkillsService.channelName),
  );

  const listed = await subagentsService.list({ workspacePath: project.rootPath });
  assert.ok(listed.agents.some((agent) => agent.name === "general-purpose"));

  assert.deepEqual(
    await subagentsService.setBuiltInModelOverride({ agentName: "Explore" }),
    { ok: true },
    "setBuiltInModelOverride must return ok",
  );
  const reviewAgent = await subagentsService.createAgent({
    config: {
      name: "smoke-reviewer",
      description: "Smoke reviewer",
      systemPrompt: "You review smoke tests.",
      tools: ["Read"],
    },
  });
  assert.deepEqual(
    await subagentsService.setEnabled({
      agentId: reviewAgent.agent.id,
      enabled: false,
    }),
    { ok: true },
    "subagents.setEnabled must return ok",
  );
  assert.deepEqual(
    await subagentsService.deleteAgent({
      agentId: reviewAgent.agent.id,
      filePath: reviewAgent.agent.path,
    }),
    { ok: true },
    "subagents.deleteAgent must return ok",
  );

  // 技能：存在时开关同样要返回 ok（空列表也能正常返回）。
  const skills = await skillsService.list({ workspacePath: project.rootPath });
  if (skills.skills.length > 0) {
    assert.deepEqual(
      await skillsService.setEnabled({
        workspacePath: project.rootPath,
        skillId: skills.skills[0]!.id,
        enabled: false,
      }),
      { ok: true },
      "skills.setEnabled must return ok",
    );
  }

  // 项目软删除后不再出现在列表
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
  await host.dispose();
  rmSync(dir, { recursive: true, force: true });
}

async function waitFor(
  predicate: () => boolean,
  // 从 2s 提到 10s：`pnpm test` 会并行跑全仓测试，Host 启动 + SQLite 迁移在
  // 满载机器上实测超过 19s（单独跑 7s）。2s 预算在并行时是假阴性来源，
  // 真实断言失败仍会立刻抛出。
  timeoutMs = 10_000,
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

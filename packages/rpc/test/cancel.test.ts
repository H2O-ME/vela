import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CancellationTokenSource,
  ChannelClient,
  ChannelServer,
  Event,
  RpcPeer,
  createLoopbackPair,
  type IChannel,
} from "@vela/rpc";

/**
 * RPC 取消传播（ZCode `RequestType.PromiseCancel` 的 JSON-RPC 版本）。
 *
 * 取消是**双向**的：本地 Promise 立刻以 Cancelled 拒绝，同时对端收到
 * `rpc.cancel` 并中止该请求的 AbortSignal。只做前者会让服务端继续跑
 * 一段没人要的长任务；只做后者会让客户端一直等到任务自然结束。
 */

function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = (): void => {
      if (predicate()) resolve();
      else if (Date.now() - started > timeoutMs) reject(new Error("waitFor timed out"));
      else setTimeout(tick, 5);
    };
    tick();
  });
}

test("rpc.cancel rejects the caller and aborts the server handler", { timeout: 5000 }, async () => {
  const [clientTransport, serverTransport] = createLoopbackPair();
  const clientPeer = new RpcPeer(clientTransport);
  const serverPeer = new RpcPeer(serverTransport);
  const server = new ChannelServer(serverPeer, "test");
  const client = new ChannelClient(clientPeer);

  let started = false;
  let cancelled = false;

  server.registerChannel("demo", {
    async call<T>(_ctx, _command, _arg, token): Promise<T> {
      started = true;
      // 模拟长任务：只在收到取消时结束。
      await new Promise<void>((resolve) => {
        if (token?.isCancellationRequested) {
          cancelled = true;
          resolve();
          return;
        }
        token?.onCancellationRequested(() => {
          cancelled = true;
          resolve();
        });
      });
      return { done: true } as T;
    },
    listen: () => Event.None,
  });
  server.ready();

  const cts = new CancellationTokenSource();
  try {
    const channel = client.getChannel<IChannel>("demo");
    const callPromise = channel.call("work", undefined, cts.token);

    await waitFor(() => started);
    cts.cancel();

    // 本地立即拒绝，不等待服务端收尾。
    await assert.rejects(callPromise, /Cancelled/);
    // 对端必须收到取消，而不是继续跑完。
    await waitFor(() => cancelled);
    assert.equal(cancelled, true);
  } finally {
    cts.dispose();
    client.dispose();
    server.dispose();
    clientPeer.dispose();
    serverPeer.dispose();
  }
});

test("a call that has already completed is unaffected by later cancellation", { timeout: 5000 }, async () => {
  const [clientTransport, serverTransport] = createLoopbackPair();
  const clientPeer = new RpcPeer(clientTransport);
  const serverPeer = new RpcPeer(serverTransport);
  const server = new ChannelServer(serverPeer, "test");
  const client = new ChannelClient(clientPeer);

  server.registerChannel("demo", {
    call: <T>(): Promise<T> => Promise.resolve("ok" as T),
    listen: () => Event.None,
  });
  server.ready();

  const cts = new CancellationTokenSource();
  try {
    const channel = client.getChannel<IChannel>("demo");
    assert.equal(await channel.call("quick", undefined, cts.token), "ok");
    cts.cancel();
    // 取消不该影响已完成调用的结果，也不该把后续调用带崩。
    assert.equal(await channel.call("quick"), "ok");
  } finally {
    cts.dispose();
    client.dispose();
    server.dispose();
    clientPeer.dispose();
    serverPeer.dispose();
  }
});

test("an already-cancelled token never sends the request", { timeout: 5000 }, async () => {
  const [clientTransport, serverTransport] = createLoopbackPair();
  const clientPeer = new RpcPeer(clientTransport);
  const serverPeer = new RpcPeer(serverTransport);
  const server = new ChannelServer(serverPeer, "test");
  const client = new ChannelClient(clientPeer);

  let invoked = false;
  server.registerChannel("demo", {
    call: <T>(): Promise<T> => {
      invoked = true;
      return Promise.resolve(undefined as T);
    },
    listen: () => Event.None,
  });
  server.ready();

  const cts = new CancellationTokenSource();
  cts.cancel();
  try {
    const channel = client.getChannel<IChannel>("demo");
    await assert.rejects(() => channel.call("work", undefined, cts.token), /Cancelled/);
    assert.equal(invoked, false, "cancelled call must not reach the server");
  } finally {
    cts.dispose();
    client.dispose();
    server.dispose();
    clientPeer.dispose();
    serverPeer.dispose();
  }
});

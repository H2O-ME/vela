import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTask } from "node:timers/promises";
import { MessageChannel } from "node:worker_threads";
import {
  CancellationTokenSource, ChannelClient, ChannelServer, Emitter, RpcPeer, RpcVerbs,
  createLoopbackPair, createMessagePortTransport, type IChannel, type MessagePortLike,
} from "@vela/rpc";

test("ready flushes only live calls and subscriptions, in order, without sending cancelled work", async (t) => {
  const [renderer, host] = createLoopbackPair();
  const posted: string[] = [];
  const clientPeer = new RpcPeer({ ...renderer, send(message) {
    posted.push((message as { method: string }).method);
    renderer.send(message);
  } });
  const serverPeer = new RpcPeer(host);
  t.after(() => clientPeer.dispose());
  const server = new ChannelServer(serverPeer, "host");
  const client = new ChannelClient(clientPeer);
  const source = new Emitter<number>();
  const calls: string[] = [];
  server.registerChannel("demo", {
    call: async <T>(_ctx: string, name: string) => { calls.push(name); return name as T; },
    listen: <T>() => source.event as import("@vela/rpc").Event<T>,
  });
  const channel = client.getChannel<IChannel>("demo");
  const cancel = new CancellationTokenSource();
  const removed = channel.call("removed", undefined, cancel.token);
  cancel.cancel();
  await assert.rejects(removed, /Cancelled/);
  const events = channel.listen<number>("changes");
  events(() => {}).dispose();
  const first = channel.call("first");
  const values: number[] = [];
  const active = events((value) => values.push(value));
  const last = channel.call("last");
  assert.deepEqual(posted, []);
  server.ready();
  assert.deepEqual(await Promise.all([first, last]), ["first", "last"]);
  assert.deepEqual(posted, [RpcVerbs.Call, RpcVerbs.Listen, RpcVerbs.Call]);
  assert.deepEqual(calls, ["first", "last"]);
  source.fire(7);
  await nextTask();
  assert.deepEqual(values, [7]);
  active.dispose();
  await nextTask();
  assert.equal(source.listenerCount(), 0);
});

test("closing a real MessagePort rejects a pre-ready call and reports subscription failure once", { timeout: 3000 }, async (t) => {
  const { port1, port2 } = new MessageChannel();
  const peer = new RpcPeer(createMessagePortTransport(port1 as unknown as MessagePortLike));
  t.after(() => { port1.close(); port2.close(); peer.dispose(); });
  const channel = new ChannelClient(peer).getChannel<IChannel>("session");
  const errors: unknown[] = [];
  const subscription = channel.listen("changes")(() => {}, (error) => errors.push(error));
  const rejected = assert.rejects(channel.call("snapshot"), /disposed|closed/i);
  port2.close();
  await rejected;
  assert.equal(errors.length, 1);
  subscription.dispose();
  await assert.rejects(channel.call("snapshot"), /disposed/i);
});

test("a client added after ready can call immediately and cancelled late channels never run", async (t) => {
  const [renderer, host] = createLoopbackPair();
  const peer = new RpcPeer(renderer);
  const serverPeer = new RpcPeer(host);
  t.after(() => peer.dispose());
  const server = new ChannelServer(serverPeer, "host");
  server.ready();
  await nextTask();
  const client = new ChannelClient(peer);
  const channel = client.getChannel<IChannel>("late");
  const token = new CancellationTokenSource();
  const pending = channel.call("cancelled", undefined, token.token);
  const subscription = channel.listen("cancelled")(() => {});
  await nextTask();
  token.cancel();
  subscription.dispose();
  await assert.rejects(pending, /Cancelled/);
  const source = new Emitter<number>();
  const calls: string[] = [];
  server.registerChannel("late", {
    call: async <T>(_ctx: string, name: string) => { calls.push(name); return name as T; },
    listen: <T>() => source.event as import("@vela/rpc").Event<T>,
  });
  assert.equal(await channel.call("active"), "active");
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(calls, ["active"]);
  assert.equal(source.listenerCount(), 0);
});

test("a failed event stream releases its actual listener and reports the failure once", async (t) => {
  const [renderer, host] = createLoopbackPair();
  const peer = new RpcPeer(renderer);
  t.after(() => peer.dispose());
  const server = new ChannelServer(new RpcPeer(host), "host");
  let fail: ((error: unknown) => void) | undefined;
  let releases = 0;
  server.registerChannel("session", {
    call: async <T>() => undefined as T,
    listen: () => (_listener, onError) => {
      fail = onError;
      return { dispose() { releases++; } };
    },
  });
  server.ready();
  const event = new ChannelClient(peer).getChannel<IChannel>("session").listen("rows");
  const errors: unknown[] = [];
  const disposable = event(() => assert.fail("unexpected data"), (error) => errors.push(error));
  await nextTask();
  assert.ok(fail);
  fail(new Error("snapshot unavailable"));
  await nextTask();
  assert.equal(releases, 1);
  assert.match(String(errors[0]), /snapshot unavailable/);
  assert.equal(errors.length, 1);
  disposable.dispose();
  assert.equal(releases, 1);
});

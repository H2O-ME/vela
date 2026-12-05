import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import type { ApprovalActivation } from "@vela/shared";
import { PlatformChannels } from "@vela/shared/channels";
import { registerApprovalNotifications } from "../src/main/approval-notifications.js";

test("Windows 同一次双路点击只导航一次，后续点击可重开，旧确认不能吃掉新点击", { skip: process.platform !== "win32" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vela-toast-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ipc = Object.assign(new EventEmitter(), { handle() {} });
  let activate!: (details: { type: string; arguments: string }) => void;
  let notice!: FakeNotice;
  class FakeNotice extends EventEmitter {
    static isSupported() { return true; }
    static handleActivation(handler: typeof activate) { activate = handler; }
    constructor(readonly options: { toastXml: string }) { super(); }
    show() { notice = this; }
  }
  const delivered: ApprovalActivation[] = [];
  const contents = {
    mainFrame: { url: "file:///vela" },
    send(channel: string, payload: ApprovalActivation) {
      assert.equal(channel, PlatformChannels.ApprovalActivated);
      delivered.push(payload);
    },
  };
  const win = {
    isDestroyed: () => false, isMinimized: () => false, isFocused: () => false,
    focus() {}, show() {}, webContents: contents,
  };
  type Register = Parameters<typeof registerApprovalNotifications>;
  const show = registerApprovalNotifications(
    { app: { getPath: () => dir }, ipcMain: ipc, Notification: FakeNotice } as unknown as Register[0],
    () => win as unknown as ReturnType<Register[1]>, () => true, () => true,
  );
  const target = { sessionId: "session", interactionId: "request" };
  show(target);
  const launch = /launch="([^"]+)"/.exec(notice.options.toastXml)![1]!.replaceAll("&amp;", "&");
  const click = () => {
    notice.emit("click");
    activate({ type: "click", arguments: launch });
  };
  click();
  assert.equal(delivered.length, 1);
  const first = delivered[0]!;
  click();
  assert.equal(delivered.length, 2);
  const second = delivered[1]!;
  assert.notEqual(first.activationId, second.activationId);
  const event = { sender: contents };
  ipc.emit(PlatformChannels.ApprovalActivationHandled, event, first);
  ipc.emit(PlatformChannels.ApprovalActivationReady, event);
  assert.deepEqual(delivered, [first, second, second]);
  ipc.emit(PlatformChannels.ApprovalActivationHandled, event, second);
  ipc.emit(PlatformChannels.ApprovalActivationReady, event);
  assert.equal(delivered.length, 3);
  click();
  assert.equal(delivered.length, 4);
});

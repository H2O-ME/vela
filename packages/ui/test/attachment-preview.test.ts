import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeDataUrlText } from "../src/components/UserInputAttachments.js";

/**
 * 文本附件预览解码：
 * base64 data URL 必须按 UTF-8 解码（中文不能乱码），非 base64 的 URL 走百分号解码。
 */

test("base64 data URL 按 UTF-8 解码", () => {
  const base64 = Buffer.from("你好，Vela\n第二行", "utf8").toString("base64");
  assert.equal(
    decodeDataUrlText(`data:text/plain;base64,${base64}`),
    "你好，Vela\n第二行",
  );
});

test("非 base64 data URL 走百分号解码", () => {
  assert.equal(decodeDataUrlText("data:text/plain,%E4%BD%A0%E5%A5%BD"), "你好");
});

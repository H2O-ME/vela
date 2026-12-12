import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COLLAPSED_USER_INPUT_CONTENT_MAX_HEIGHT_PX,
  isUserInputContentOverflowing,
  resolveUserInputContentMaxHeight,
} from "../src/components/UserInputBody.js";
import { getComposerAttachmentTypeLabel } from "../src/components/ComposerAttachmentsBar.js";

/**
 * 用户正文折叠与附件类型标签（照 ZCode `ConversationUserInputBody` +
 * `getComposerAttachmentTypeLabel`）：
 * - 120px 阈值 + 1px 容忍，溢出才可展开；
 * - 展开高度取 max(实测, 120)，收起固定 120；
 * - 附件类型标签：有扩展名取扩展名大写，否则取 mime 子类型大写。
 */

describe("user input body collapse", () => {
  it("collapsed threshold is 120px with 1px tolerance", () => {
    assert.equal(COLLAPSED_USER_INPUT_CONTENT_MAX_HEIGHT_PX, 120);
    assert.equal(isUserInputContentOverflowing(119), false);
    assert.equal(isUserInputContentOverflowing(120), false);
    assert.equal(isUserInputContentOverflowing(121), false);
    assert.equal(isUserInputContentOverflowing(122), true);
  });

  it("expanded height uses measured scroll height, collapsed stays 120px", () => {
    assert.equal(resolveUserInputContentMaxHeight(false, 500), "120px");
    assert.equal(resolveUserInputContentMaxHeight(true, 500), "500px");
    assert.equal(resolveUserInputContentMaxHeight(true, 80), "120px");
  });
});

describe("composer attachment type label", () => {
  it("prefers filename extension, falls back to mime subtype", () => {
    assert.equal(getComposerAttachmentTypeLabel("notes.md", "text/markdown"), "MD");
    assert.equal(getComposerAttachmentTypeLabel("archive.TAR.GZ", "application/gzip"), "GZ");
    assert.equal(getComposerAttachmentTypeLabel("noext", "text/plain"), "PLAIN");
    assert.equal(getComposerAttachmentTypeLabel("dir/file.json", "application/json"), "JSON");
  });
});

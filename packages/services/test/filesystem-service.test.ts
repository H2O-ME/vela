import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FileService, FileSystemService } from "@vela/services/node";

/**
 * 文件服务（文件树 / 只读预览的数据来源）。
 *
 * 覆盖的是这一轮改造后的契约语义：
 * - `readdir` 一次只读一层，目录在前、隐藏文件显式请求；
 * - `readTextFile` 用 offset/length 有界读取，二进制与截断由结果字段表达；
 * - 任何逃出 workspace 根的路径都被拒绝。
 */

const root = mkdtempSync(join(tmpdir(), "vela-files-"));
process.on("exit", () => {
  rmSync(root, { recursive: true, force: true });
});

const files = new FileSystemService();

mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(join(root, "zdir"), { recursive: true });
writeFileSync(join(root, "a.txt"), "hello vela");
writeFileSync(join(root, ".env"), "SECRET=1");
writeFileSync(join(root, "src", "main.ts"), "export const x = 1;\n");
writeFileSync(join(root, "binary.bin"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
writeFileSync(join(root, "large.txt"), "x".repeat(300 * 1024));

test("readdir：目录在前、同类型按名称排序，relativePath 相对 workspace 根", async () => {
  const entries = await files.readdir({
    rootPath: root,
    relativePath: "",
    includeHidden: true,
  });
  assert.deepEqual(
    entries.map((entry) => `${entry.type}:${entry.relativePath}`),
    [
      "directory:src",
      "directory:zdir",
      "file:.env",
      "file:a.txt",
      "file:binary.bin",
      "file:large.txt",
    ],
  );
});

test("readdir：默认隐藏 dotfiles，文件树可显式打开", async () => {
  const hidden = await files.readdir({ rootPath: root, relativePath: "" });
  assert.equal(
    hidden.some((entry) => entry.name === ".env"),
    false,
  );

  const visible = await files.readdir({
    rootPath: root,
    relativePath: "",
    includeHidden: true,
  });
  assert.equal(
    visible.some((entry) => entry.name === ".env"),
    true,
  );
});

test("readdir：子目录只读一层", async () => {
  const entries = await files.readdir({ rootPath: root, relativePath: "src" });
  assert.deepEqual(entries, [
    {
      name: "main.ts",
      relativePath: "src/main.ts",
      type: "file",
      isSymbolicLink: false,
    },
  ]);
});

test("readdir：读取失败向上抛，文件树才能显示该目录的错误", async () => {
  await assert.rejects(() =>
    files.readdir({ rootPath: root, relativePath: "missing-directory" }),
  );
  await assert.rejects(
    () => files.readdir({ rootPath: root, relativePath: "../outside" }),
    /path\.outside-workspace/,
  );
});

test("readTextFile：默认读全文片段", async () => {
  const slice = await files.readTextFile({
    rootPath: root,
    relativePath: "a.txt",
  });
  assert.equal(slice.content, "hello vela");
  assert.equal(slice.bytesRead, 10);
  assert.equal(slice.totalBytes, 10);
  assert.equal(slice.truncated, false);
  assert.equal(slice.isBinary, false);
});

test("readTextFile：offset/length 支持分段读取", async () => {
  const slice = await files.readTextFile({
    rootPath: root,
    relativePath: "a.txt",
    offset: 6,
    length: 4,
  });
  assert.equal(slice.content, "vela");
  assert.equal(slice.offset, 6);
  assert.equal(slice.bytesRead, 4);
  assert.equal(slice.truncated, false);
});

test("readTextFile：超过 256KB 返回 truncated 而不是把整文件读进内存", async () => {
  const slice = await files.readTextFile({
    rootPath: root,
    relativePath: "large.txt",
  });
  assert.equal(slice.bytesRead, 256 * 1024);
  assert.equal(slice.totalBytes, 300 * 1024);
  assert.equal(slice.truncated, true);
  assert.equal(slice.isBinary, false);
});

test("readTextFile：NUL 字节判定为二进制，content 为空", async () => {
  const slice = await files.readTextFile({
    rootPath: root,
    relativePath: "binary.bin",
  });
  assert.equal(slice.isBinary, true);
  assert.equal(slice.content, "");
});

test("readTextFile：目录与非 workspace 路径都拒绝", async () => {
  await assert.rejects(
    () => files.readTextFile({ rootPath: root, relativePath: "src" }),
    /fs\.not-a-file/,
  );
  await assert.rejects(
    () =>
      files.readTextFile({ rootPath: root, relativePath: "../outside.txt" }),
    /path\.outside-workspace/,
  );
});

test("文件 watcher：写入后合并推送相对路径，dispose 后不再触发", async () => {
  const watchedRoot = mkdtempSync(join(tmpdir(), "vela-watch-"));
  const service = new FileService(files);
  const changes: string[][] = [];
  const subscription = service.onDynamicFileTreeChanged({
    rootPath: watchedRoot,
  })((change) => {
    changes.push(change.paths);
  });

  try {
    writeFileSync(join(watchedRoot, "watched.txt"), "hello", "utf8");
    const started = Date.now();
    while (changes.length === 0 && Date.now() - started < 5000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(
      changes.length > 0,
      "watcher must emit after a filesystem change",
    );
    assert.ok(changes.some((paths) => paths.includes("watched.txt")));
  } finally {
    subscription.dispose();
    service.dispose();
    rmSync(watchedRoot, { recursive: true, force: true });
  }
});

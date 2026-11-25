/**
 * 下载并安装 Electron 发行包。
 *
 * 为什么自己实现：本机 pnpm 跳过了 electron 的 postinstall，缓存里的 zip 又是
 * 中断下载的残片（存在 .partN 文件），用 bsdtar 解压会报 ZIP -3。
 * 这里直接用 Node 的 https 重新下载完整包并解压，绕过缓存。
 *
 * 用法：node scripts/install-electron.mjs [--force]
 */
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const FORCE = process.argv.includes("--force");
const ELECTRON_VERSION = "45.4.1";

const electronDir = join(process.cwd(), "apps", "desktop", "node_modules", "electron");
const distDir = join(electronDir, "dist");
const binaryName = process.platform === "win32" ? "electron.exe" : "electron";

if (!existsSync(electronDir)) {
  console.error("[install-electron] electron package not found at", electronDir);
  process.exit(1);
}

if (!FORCE && existsSync(join(distDir, binaryName))) {
  await ensurePathFile();
  console.log("[install-electron] already installed");
  process.exit(0);
}

const arch = process.arch === "arm64" ? "arm64" : "x64";
const platformKey =
  process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
const fileName = "electron-v" + ELECTRON_VERSION + "-" + platformKey + "-" + arch + ".zip";
const url = "https://github.com/electron/electron/releases/download/v" + ELECTRON_VERSION + "/" + fileName;

const downloadDir = join(process.cwd(), ".cache");
await mkdir(downloadDir, { recursive: true });
const zipPath = join(downloadDir, fileName);

console.log("[install-electron] downloading", url);
await download(url, zipPath);

const size = (await stat(zipPath)).size;
if (size < 50 * 1024 * 1024) {
  console.error("[install-electron] downloaded archive looks too small:", size);
  process.exit(1);
}

console.log("[install-electron] extracting to", distDir);
await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

// 必须用 System32 的 bsdtar：Git Bash 的 GNU tar 会把 "C:\..." 解析成远程主机。
const systemTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
const tarBinary = existsSync(systemTar) ? systemTar : "tar";
await execFileAsync(tarBinary, ["-xf", zipPath, "-C", distDir], { windowsHide: true });

if (!existsSync(join(distDir, binaryName))) {
  console.error("[install-electron] extraction finished but binary is missing");
  process.exit(1);
}

await ensurePathFile();
await rm(zipPath, { force: true });
console.log("[install-electron] done");
process.exit(0);

async function download(from, to) {
  const response = await fetch(from, { redirect: "follow" });
  if (!response.ok || !response.body) {
    console.error("[install-electron] download failed:", response.status, response.statusText);
    process.exit(1);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(to));
}

/**
 * electron/index.js 靠 path.txt 定位二进制；postinstall 正常时会写入该文件。
 * 我们自行安装，必须补上它，否则 require("electron") 会再次触发下载。
 */
async function ensurePathFile() {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(electronDir, "path.txt"), binaryName, "utf8");
}

// 清理可能残留的残缺缓存，避免下次误用。
async function cleanupBrokenCache() {
  const cacheRoot = join(process.env.LOCALAPPDATA ?? "", "electron", "Cache");
  if (!existsSync(cacheRoot)) return;
  const entries = await readdir(cacheRoot).catch(() => []);
  for (const entry of entries) {
    if (entry.includes(".part")) await rm(join(cacheRoot, entry), { force: true });
  }
}
await cleanupBrokenCache();

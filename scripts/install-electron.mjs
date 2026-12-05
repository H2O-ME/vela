/** Repair the workspace Electron installation, including interrupted downloads. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const requireDesktop = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const requireElectron = createRequire(requireDesktop.resolve("electron/package.json"));
const { version } = requireElectron("./package.json");
const packageDir = dirname(requireDesktop.resolve("electron/package.json"));
const dist = join(packageDir, "dist");
const binary = process.platform === "win32" ? "electron.exe" :
  process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron";
const force = process.argv.includes("--force");
const installedVersion = await readFile(join(dist, "version"), "utf8").catch(() => "");
if (!force && installedVersion.trim().replace(/^v/, "") === version && existsSync(join(dist, binary))) {
  await writeFile(join(packageDir, "path.txt"), binary);
  console.log("[install-electron] already installed");
} else {
  // Use the same pinned checksums and download library as Electron's installer.
  const { downloadArtifact } = requireElectron("@electron/get");
  const archive = await downloadArtifact({
    version, artifactName: "electron", platform: process.platform, arch: process.arch,
    checksums: requireElectron("./checksums.json"), force,
  });
  const staging = await mkdtemp(join(packageDir, "vela-install-"));
  const backup = join(staging, "previous-dist");
  try {
    const unpacked = await mkdtemp(join(staging, "new-dist-"));
    if (process.platform === "win32") {
      const tar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
      await promisify(execFile)(tar, ["-xf", archive, "-C", unpacked], { windowsHide: true });
    } else {
      // GNU tar on Linux cannot unpack a ZIP. Use Electron's own platform-aware extractor.
      const { extract } = requireElectron("@electron-internal/extract-zip");
      await extract(archive, { dir: unpacked });
    }
    if (!existsSync(join(unpacked, binary))) throw new Error("Electron executable missing in archive");
    const extractedVersion = await readFile(join(unpacked, "version"), "utf8");
    if (extractedVersion.trim().replace(/^v/, "") !== version) throw new Error("Unexpected Electron version in archive");
    if (existsSync(dist)) await rename(dist, backup);
    try {
      await rename(unpacked, dist);
      await writeFile(join(packageDir, "path.txt"), binary);
    } catch (error) {
      if (existsSync(backup)) {
        if (existsSync(dist)) await rename(dist, unpacked);
        await rename(backup, dist);
      }
      throw error;
    }
    await rm(backup, { recursive: true, force: true });
    console.log("[install-electron] done");
  } finally {
    // A locked installation may prevent rollback. Keep the backup in that case.
    if (!existsSync(backup)) await rm(staging, { recursive: true, force: true });
  }
}

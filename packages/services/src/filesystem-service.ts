import { readdir, readFile, stat } from "node:fs/promises";
import { join, normalize, resolve, sep } from "node:path";

/**
 * 只读文件系统服务（供 UI 的文件树与预览使用）。
 *
 * 刻意只提供"读"能力：写入一律经由 Agent 工具（带权限裁决）完成。
 * 如果 UI 也能直接写文件，就会绕过权限系统，出现"用户批准了 Agent 才能改文件，
 * 但 UI 自己能随便改"的漏洞。
 */

export interface DirectoryEntry {
  name: string;
  relativePath: string;
  kind: "file" | "directory";
}

const MAX_TEXT_BYTES = 512 * 1024;
const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".next",
  "dist",
  "out",
  "build",
  "target",
  ".venv",
  "__pycache__",
  ".turbo",
  ".cache",
]);

export class FileSystemService {
  async listDirectory(input: {
    rootPath: string;
    relativePath: string;
    depth: number;
  }): Promise<DirectoryEntry[]> {
    const root = normalize(resolve(input.rootPath));
    const base = this.resolveInside(root, input.relativePath);

    const entries: DirectoryEntry[] = [];
    await this.walk(root, base, input.relativePath, input.depth, entries);
    return entries;
  }

  async readText(input: {
    rootPath: string;
    relativePath: string;
  }): Promise<{ content: string; truncated: boolean }> {
    const root = normalize(resolve(input.rootPath));
    const target = this.resolveInside(root, input.relativePath);

    const stats = await stat(target);
    if (stats.isDirectory()) throw new Error("fs.is-directory");
    if (stats.size > MAX_TEXT_BYTES) {
      const content = await readFile(target, "utf8");
      return { content: content.slice(0, MAX_TEXT_BYTES), truncated: true };
    }

    return { content: await readFile(target, "utf8"), truncated: false };
  }

  private async walk(
    root: string,
    absoluteDir: string,
    relativeDir: string,
    depth: number,
    out: DirectoryEntry[],
  ): Promise<void> {
    const entries = await readdir(absoluteDir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;

    // 目录在前、同类按名称排序：与主流文件树一致，用户浏览时不会因为顺序随机而迷失。
    const sorted = [...entries].sort((a, b) => {
      const aDir = a.isDirectory() ? 0 : 1;
      const bDir = b.isDirectory() ? 0 : 1;
      if (aDir !== bDir) return aDir - bDir;
      return a.name.localeCompare(b.name);
    });

    for (const entry of sorted) {
      const relativePath = relativeDir === "" ? entry.name : relativeDir + "/" + entry.name;
      const isDirectory = entry.isDirectory();

      if (isDirectory && IGNORED_DIRECTORIES.has(entry.name)) continue;

      out.push({
        name: entry.name,
        relativePath,
        kind: isDirectory ? "directory" : "file",
      });

      if (isDirectory && depth > 1) {
        await this.walk(root, join(absoluteDir, entry.name), relativePath, depth - 1, out);
      }
    }
  }

  private resolveInside(root: string, relativePath: string): string {
    const target = relativePath === "" ? root : normalize(resolve(root, relativePath));
    const withSeparator = root.endsWith(sep) ? root : root.concat(sep);
    if (target !== root && !target.startsWith(withSeparator)) {
      throw new Error("path.outside-workspace");
    }
    return target;
  }
}

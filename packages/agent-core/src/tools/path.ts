import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ExternalReadScope } from "@vela/shared";
import type { ToolContext } from "../tool.js";

export class PathOutsideWorkspaceError extends Error {
  constructor() {
    super("Path resolves outside the workspace root");
    this.name = "PathOutsideWorkspaceError";
  }
}

/** Normalize a tool path without granting access to the resulting target. */
export function resolveWorkspacePath({ rootPath, inputPath }: ResolveOptions): string {
  const path = inputPath.trim();
  if (!path) throw new Error("Path must not be empty");
  if (process.platform === "win32") {
    const winPath = path.replaceAll("/", "\\");
    const tail = winPath.replace(/^[a-z]:\\/i, "");
    if (/^\\\\[?.]\\/.test(winPath) || tail.includes(":") ||
        tail.split("\\").some((part) => /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
      throw new Error("Unsupported Windows file path");
    }
  }
  return resolve(rootPath, path);
}

/** Resolve links even in a parent of a new file. Never treat a dangling link as a new file. */
async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const entry = await lstat(path).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== "ENOENT") throw cause;
      return null;
    });
    if (entry) throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await canonicalPath(parent), basename(path));
  }
}

export function isInside(root: string, target: string): boolean {
  const fromRoot = relative(root, target);
  return fromRoot !== ".." && !fromRoot.startsWith(".." + sep) && !isAbsolute(fromRoot);
}

/** realpath preserves distinct entries even in case-sensitive Windows directories. */
export function isInsideCanonicalRoot(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}

export interface ResolveOptions {
  rootPath: string;
  inputPath: string;
  allowCreate?: boolean;
}

/** Existing synchronous API checks path syntax; filesystem operations must also resolve links. */
export function resolveInsideWorkspace(options: ResolveOptions): string {
  const target = resolveWorkspacePath(options);
  if (!isInside(resolve(options.rootPath), target)) throw new PathOutsideWorkspaceError();
  return target;
}

export async function resolveWritablePath(root: string, input: string): Promise<string> {
  const requested = resolveInsideWorkspace({ rootPath: root, inputPath: input });
  const target = await canonicalPath(requested);
  if (!isInsideCanonicalRoot(await realpath(root), target)) throw new PathOutsideWorkspaceError();
  const info = await stat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (info?.isFile() && info.nlink > 1) {
    throw new Error("Cannot change a file with multiple hard links");
  }
  return target;
}

/** Carry the exact authorized directory through a walk, including descendant checks. */
export async function resolveReadablePath(
  context: ToolContext,
  input: string,
  expected: ExternalReadScope["kind"] | "either",
): Promise<{ path: string; workspace: string; external: boolean; scope?: ExternalReadScope }> {
  context.signal.throwIfAborted();
  const requested = resolveWorkspacePath({ rootPath: context.rootPath, inputPath: input });
  const workspace = await realpath(context.rootPath);
  let approved: ExternalReadScope | undefined;
  if (process.platform === "win32" && requested.startsWith("\\\\") &&
      !isInside(resolve(context.rootPath), requested)) {
    // Resolving a Windows network path can itself open a connection to the share.
    if (!context.requestExternalRead) throw new PathOutsideWorkspaceError();
    approved = { path: requested, kind: expected === "directory" ? "directory" : "file" };
    await context.requestExternalRead(approved);
    context.signal.throwIfAborted();
  }
  const path = await canonicalPath(requested);
  const external = !isInsideCanonicalRoot(workspace, path);
  let scope: ExternalReadScope | undefined;
  if (external) {
    if (!context.requestExternalRead) throw new PathOutsideWorkspaceError();
    // Grep accepts a file or a directory. Classify the target before constructing its scope.
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (info && expected !== "either" && info.isDirectory() !== (expected === "directory")) {
      throw new Error(expected === "file" ? "Read requires a file" : "Glob requires a directory");
    }
    const kind = expected === "either" ? (info?.isDirectory() ? "directory" : "file") : expected;
    scope = { path, kind };
    if (approved?.path !== path || approved.kind !== kind) {
      await context.requestExternalRead(scope);
    }
    context.signal.throwIfAborted();
    if ((await canonicalPath(requested)) !== path) throw new Error("File target changed during approval");
  }
  context.signal.throwIfAborted();
  context.onReadAccessReady?.();
  return { path, workspace, external, ...(scope ? { scope } : {}) };
}

/** Skip a descendant whose symlink target has moved outside the approved search root. */
export async function resolveSearchChild(root: string, target: string): Promise<string | null> {
  const canonical = await realpath(target).catch(() => null);
  return canonical !== null && isInsideCanonicalRoot(root, canonical) ? canonical : null;
}

export function toDisplayPath(root: string, absolute: string): string {
  if (!isInsideCanonicalRoot(root, absolute)) return absolute;
  return relative(root, absolute).split(sep).join("/") || ".";
}

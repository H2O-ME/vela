import { realpath } from "node:fs/promises";
import { basename, win32 } from "node:path";
import { BrowserWindow, dialog } from "electron";

/**
 * 交给系统打开前的可执行类文件确认（照 ZCode `file-open-apps/executableOpenGuard.ts`）。
 *
 * `shell.openPath` 会按系统关联直接执行 .bat/.cmd/.hta 等文件；renderer 传来的
 * 路径虽然源头是 Host 服务（项目根 / workspace 文件），但 IPC 入口不信任
 * renderer——命中本平台"交给系统打开会执行"的后缀时先弹确认框，
 * 只确认、不禁止。默认按钮与 Esc 都是取消。
 */
const EXECUTABLE_EXTENSIONS: Partial<
  Record<NodeJS.Platform, ReadonlySet<string>>
> = {
  darwin: new Set([
    "app",
    "command",
    "tool",
    "terminal",
    "scpt",
    "scptd",
    "applescript",
    "workflow",
    "action",
    "pkg",
    "mpkg",
    "fileloc",
    "inetloc",
    "webloc",
    "mobileconfig",
    "jar",
    "osax",
    "prefpane",
  ]),
  win32: new Set([
    "exe",
    "com",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "hta",
    "lnk",
    "url",
    "scr",
    "pif",
    "msi",
    "msp",
    "reg",
    "cpl",
    "inf",
    "appref-ms",
    "settingcontent-ms",
    "jar",
  ]),
  linux: new Set(["desktop", "sh", "run", "appimage", "jar"]),
};

function fileExtension(path: string): string {
  // Windows 路径可能带反斜杠；NFKC 让全角后缀与系统识别的 ASCII 后缀一致。
  const name = win32
    .basename(basename(path))
    .normalize("NFKC")
    .trim()
    .toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

/** 路径本身或其真实目标（符号链接）命中当前平台的可执行类后缀时返回 true。 */
export async function isExecutableFilePath(path: string): Promise<boolean> {
  const extensions = EXECUTABLE_EXTENSIONS[process.platform];
  if (!extensions) return false;
  const target = await realpath(path).catch(() => path);
  return (
    extensions.has(fileExtension(path)) || extensions.has(fileExtension(target))
  );
}

/** 用户确认后返回 true；取消不是错误，调用方按"什么都不发生"处理。 */
export async function confirmExecutableOpen(path: string): Promise<boolean> {
  const name = win32.basename(basename(path));
  const options = {
    type: "warning" as const,
    title: "Vela",
    message: "此文件打开后可能执行命令",
    detail: `「${name}」会被系统当作程序或脚本运行。只在你信任它的来源时继续。`,
    buttons: ["取消", "仍然打开"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const parent = BrowserWindow.getFocusedWindow();
  const { response } = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options);
  return response === 1;
}

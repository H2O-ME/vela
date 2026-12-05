import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserWindow, Rectangle } from "electron";

/**
 * 窗口尺寸持久化（照 ZCode `desktopWindowSize.ts` 的机制）。
 *
 * 偏离：ZCode 存进 settings 服务；Vela 的主进程不持有设置服务
 * （业务配置归 Host），且恢复必须发生在 `new BrowserWindow` 之前，
 * 而 Host 在窗口创建之后才启动——所以主进程把状态落在
 * `<userData>/window-state.json`，只承载这一项 UI 事实。
 */

export const DEFAULT_WINDOW_WIDTH = 1280;
export const DEFAULT_WINDOW_HEIGHT = 820;
export const MIN_WINDOW_WIDTH = 720;
export const MIN_WINDOW_HEIGHT = 480;
const WINDOW_SIZE_PERSIST_DEBOUNCE_MS = 250;

export interface WindowSizeState {
  width: number;
  height: number;
  /** 独立保存：最大化时 getBounds 等于工作区，直接存会覆盖用户最后一次手动尺寸。 */
  maximized: boolean;
}

interface PersistedWindowState {
  width?: unknown;
  height?: unknown;
  maximized?: unknown;
}

function clampDimension(
  value: number,
  minimum: number,
  available: number,
): number {
  const maximum = Math.max(minimum, Math.floor(available));
  return Math.min(Math.max(Math.floor(value), minimum), maximum);
}

export function resolveWindowState(
  persisted: PersistedWindowState | undefined,
  workAreaSize: Pick<Rectangle, "width" | "height">,
): WindowSizeState {
  const width =
    typeof persisted?.width === "number"
      ? persisted.width
      : DEFAULT_WINDOW_WIDTH;
  const height =
    typeof persisted?.height === "number"
      ? persisted.height
      : DEFAULT_WINDOW_HEIGHT;
  return {
    width: clampDimension(width, MIN_WINDOW_WIDTH, workAreaSize.width),
    height: clampDimension(height, MIN_WINDOW_HEIGHT, workAreaSize.height),
    maximized: persisted?.maximized === true,
  };
}

type WindowSizePersistenceTarget = Pick<
  BrowserWindow,
  "getNormalBounds" | "isDestroyed" | "isMaximized" | "on"
>;

/**
 * 挂载防抖持久化：resize 高频触发只保存稳定值；maximize/unmaximize 立即写；
 * close 只取消未触发的防抖，不再发起新写入（应用退出可能等不到异步完成）。
 * 始终读 `getNormalBounds`——最大化时的 bounds 是工作区，不是用户的普通尺寸。
 */
export function attachWindowStatePersistence(
  win: WindowSizePersistenceTarget,
  save: (state: WindowSizeState) => Promise<void>,
  onSaveError: (error: unknown) => void = () => undefined,
): void {
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSave = Promise.resolve();

  const persistCurrentState = (): void => {
    if (win.isDestroyed()) return;
    const bounds = win.getNormalBounds();
    const state: WindowSizeState = {
      width: Math.max(MIN_WINDOW_WIDTH, Math.floor(bounds.width)),
      height: Math.max(MIN_WINDOW_HEIGHT, Math.floor(bounds.height)),
      maximized: win.isMaximized(),
    };
    lastSave = lastSave.then(() => save(state)).catch(onSaveError);
  };

  const clearResizeTimer = (): void => {
    if (resizeTimer === null) return;
    clearTimeout(resizeTimer);
    resizeTimer = null;
  };

  win.on("resize", () => {
    clearResizeTimer();
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      persistCurrentState();
    }, WINDOW_SIZE_PERSIST_DEBOUNCE_MS);
  });
  win.on("maximize", () => {
    clearResizeTimer();
    persistCurrentState();
  });
  win.on("unmaximize", () => {
    clearResizeTimer();
    persistCurrentState();
  });
  win.on("close", clearResizeTimer);
}

/** 读 + 解析都放不下信任：损坏的 JSON 按无状态处理，回到默认尺寸。 */
export async function readPersistedWindowState(
  userDataDir: string,
): Promise<PersistedWindowState | undefined> {
  try {
    const raw = await readFile(join(userDataDir, "window-state.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    return parsed as PersistedWindowState;
  } catch {
    return undefined;
  }
}

/** 临时文件 + rename：进程中途被杀不会留下半截 JSON（下次读取按损坏处理，可自愈）。 */
export async function writePersistedWindowState(
  userDataDir: string,
  state: WindowSizeState,
): Promise<void> {
  const target = join(userDataDir, "window-state.json");
  const temp = `${target}.tmp`;
  await writeFile(temp, `${JSON.stringify(state)}\n`, "utf8");
  await rename(temp, target);
}

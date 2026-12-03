import { create } from "zustand";

/**
 * 「完全访问」确认的挂起请求（照 ZCode `confirmDialogStore` 的
 * `presentation: "yolo-confirmation"`，Vela 只保留这一种展示形态）。
 *
 * 为什么要有独立 store：进入 yolo 的入口不止快捷键——权限菜单与工具栏
 * 快捷键是两套组件，各自持有确认框会得到两个并存的弹窗，也记不住"确认中"
 * 这个互斥状态。ZCode 用全局确认框 store 收口所有入口，Vela 同样把待确认
 * 意图放这里，由 `ComposerYoloConfirmation` 单实例渲染。
 *
 * `scopeKey` 是请求发起时的目标（会话 id 或草稿项目 id）。确认期间用户切走
 * 会话/项目时，旧意图不能把新目标切成完全访问——ZCode 的
 * `useYoloModeConfirmation` 在 scope 变化时 abort 掉待确认请求，Vela 由
 * `ComposerYoloConfirmation` 比对当前 scope 后自动取消，效果一致。
 */
export interface PendingYoloConfirmation {
  scopeKey: string | null;
  /** 确认后落成的动作（写入目标模式）；必须由请求方闭包捕获目标。 */
  apply(): void;
}

/** 与 composer 草稿同形的权限目标作用域（ZCode 用任务/草稿对象本身做 scope）。 */
export function permissionScopeKey(
  sessionId: string | null,
  projectId: string | null,
): string | null {
  if (sessionId) return `session:${sessionId}`;
  if (projectId) return `draft:${projectId}`;
  return null;
}

interface YoloConfirmationState {
  pending: PendingYoloConfirmation | null;
  request(entry: PendingYoloConfirmation): void;
  settle(confirmed: boolean): void;
}

export const useYoloConfirmationStore = create<YoloConfirmationState>(
  (set, get) => ({
    pending: null,
    request: (entry) => {
      // 与 ZCode 一致：已有确认在途时忽略新请求，不排队也不覆盖。
      if (get().pending) return;
      set({ pending: entry });
    },
    settle: (confirmed) => {
      const pending = get().pending;
      if (!pending) return;
      set({ pending: null });
      if (confirmed) pending.apply();
    },
  }),
);

/**
 * 请求进入「完全访问」的确认；非 yolo 目标直接落成（ZCode
 * `useYoloModeConfirmation` 的同一条短路）。
 */
export function requestPermissionModeChange(
  nextMode: string,
  currentMode: string | undefined,
  scopeKey: string | null,
  apply: () => void,
): void {
  if (nextMode !== "yolo" || currentMode === "yolo") {
    apply();
    return;
  }
  useYoloConfirmationStore.getState().request({ scopeKey, apply });
}

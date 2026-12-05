/**
 * StoreProvider —— 初始化 Zustand store 并通过 React Context 提供。
 *
 * 逐字对齐 ZCode `packages/ui/src/store/StoreProvider.tsx`。
 *
 * 在应用根部挂载。Vela 目前没有跨窗口广播，因此 Provider 只负责
 * 注入服务访问器；将来加 broadcast 时按 ZCode 的方式作为第二个 prop 传入。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import type { ServiceAccess } from "@vela/client";
import { setServiceAccess, useWorkbench, type WorkbenchActions, type WorkbenchState } from "./workbench.js";

/**
 * 导出 Context 供测试直接注入已构造的 store 实例。
 */
export const StoreContext = createContext<typeof useWorkbench | null>(null);

/** A request arriving in the background must never dismiss a prompt. Only a deliberate navigation does. */
export function useDismissOnApprovalNavigation(open: boolean, dismiss: () => void): void {
  const store = useContext(StoreContext);
  useEffect(() => {
    if (!open || !store) return;
    return store.subscribe((next, previous) => {
      if (next.selectedApproval && next.selectedApproval !== previous.selectedApproval) dismiss();
    });
  }, [open, store, dismiss]);
}

/**
 * 服务访问器 Context。
 *
 * 会话数据走 store（增量流），但文件树、终端这类"请求/响应 + 自有事件流"
 * 的域直接拿服务访问器更合适：把它们塞进全局 store 会让每个终端输出
 * 都触发整个工作台重渲染。ZCode 同样通过 context 暴露远端服务。
 */
const ServicesContext = createContext<ServiceAccess | null>(null);

export function StoreProvider({
  services,
  children,
}: {
  services: ServiceAccess;
  children: ReactNode;
}) {
  // 只在首次渲染时注入，避免 HMR 重复注入
  const injectedRef = useRef(false);
  if (!injectedRef.current) {
    setServiceAccess(services);
    injectedRef.current = true;
  }

  return (
    <ServicesContext.Provider value={services}>
      <StoreContext.Provider value={useWorkbench}>{children}</StoreContext.Provider>
    </ServicesContext.Provider>
  );
}

/** 取服务访问器。组件用它调用不属于会话投影的服务（file / terminal / git）。 */
export function useVelaServices(): ServiceAccess {
  const services = useContext(ServicesContext);
  if (!services) {
    throw new Error("useVelaServices 必须在 StoreProvider 内使用");
  }
  return services;
}

/**
 * 消费 store 的 hook。
 *
 * 用法（**必须传 selector**，不要订阅整个 store）：
 *   const rows = useVelaStore((s) => s.rows);
 *   const send = useVelaStore((s) => s.sendMessage);
 *
 * 订阅整个 store 会让任何字段变化都触发重渲染——在流式输出下
 * 每个 delta 都会重渲染整棵组件树，表现是输入框卡顿。
 */
export function useVelaStore<T>(selector: (state: WorkbenchState & WorkbenchActions) => T): T {
  const store = useContext(StoreContext);
  if (!store) {
    throw new Error("useVelaStore 必须在 StoreProvider 内使用");
  }
  return useStore(store, selector);
}

/**
 * 带默认值的容错版：展示组件在无 Provider 时（静态渲染、单测）也能工作。
 *
 * selector 返回值与 defaultValue 都必须引用稳定，否则会造成无限重渲染。
 */
export function useVelaStoreWithDefault<T>(
  selector: (state: WorkbenchState & WorkbenchActions) => T,
  defaultValue: T,
): T {
  const store = useContext(StoreContext);
  const subscribe = useCallback(
    (onStoreChange: () => void) => (store ? store.subscribe(onStoreChange) : () => {}),
    [store],
  );
  const getSnapshot = () => (store ? selector(store.getState()) : defaultValue);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

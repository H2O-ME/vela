import { createContext } from "react";
import type { ServiceAccess } from "@vela/client";
import type { useWorkbench } from "./workbench.js";

// 保持独立的运行时依赖边界。界面、文案或 store 实现热更新时，已挂载的
// Provider 和刷新后的消费者仍需使用同一对 Context。
export const StoreContext = createContext<typeof useWorkbench | null>(null);
export const ServicesContext = createContext<ServiceAccess | null>(null);

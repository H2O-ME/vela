import type { VelaClient } from "@vela/client";
import type { VelaBridge, VelaHostEvents } from "./bridge.js";

/**
 * renderer 侧的全局声明。
 *
 * 只声明"由 renderer 入口显式挂载"的对象，且全部可选——
 * 未挂到 window 时（单测、静态渲染）访问应得到 undefined，而不是假装存在。
 * 这是"不把环境假设写进类型"的做法：类型说有，代码就会省掉判空。
 *
 * 注意：本文件必须被**消费方的编译单元**加载才会生效。
 * 单纯 `include` 在 ui 的 tsconfig 里只对 ui 自己有效；
 * desktop / renderer 需要在自己的 env.d.ts 里 `import "@vela/ui/globals"`。
 */
declare global {
  interface Window {
    /** RPC 客户端：由 renderer 入口在收到 MessagePort 后构造并挂载。 */
    velaClient?: VelaClient;
    /** 原生能力桥。所有方法都是"用户主动触发的 UI 动作"，不供后台逻辑调用。 */
    vela?: VelaBridge;
    /** Host 进程生命周期事件。 */
    velaHostEvents?: VelaHostEvents;
  }

  // Vite 注入的 import.meta.env 类型声明（ZCode `test-actions.ts` 同款做法）。
  // ui 包不依赖 vite/client 类型包，只在用到的字段上声明最小形状。
  interface ImportMeta {
    readonly env?: { readonly BASE_URL?: string } & Record<string, unknown>;
  }
}

export {};

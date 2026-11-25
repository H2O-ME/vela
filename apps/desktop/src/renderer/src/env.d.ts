import type {} from "@vela/ui/globals";

/**
 * Renderer 的类型环境。
 *
 * 导入 `@vela/ui/globals` 以获得 `window.velaClient` / `window.vela` /
 * `window.velaHostEvents` 的全局声明。
 *
 * 这里用副作用式类型导入而不是在本地重声明一遍：
 * 全局声明的唯一来源必须是一处，否则 UI 组件里看到的 Window 类型
 * 与 renderer 入口里看到的会不一致，且不一致只在某一侧编译时才暴露。
 */
export {};

/**
 * RPC 服务频道名。
 *
 * 对齐 ZCode `packages/shared/src/channels.ts` 的 `ServiceChannels`：
 * **频道名是跨进程契约，只在 shared 里定义一次。**
 * 业务代码禁止出现频道名字面量——散落各处的字面量最难发现的一类 bug 是
 * "注册用 project、调用用 projects"，只会在运行时表现为 method not found。
 *
 * 放在 `@vela/shared` 而不是 `@vela/services` 的理由同 ZCode：
 * client（renderer 侧）需要频道名去组装代理，而 client 不应该依赖服务实现。
 */
export const ServiceChannels = {
  Project: "project",
  Session: "session",
  Agent: "agent",
  Provider: "provider",
  File: "file",
  Git: "git",
  Terminal: "terminal",
  App: "app",
} as const;

export type ServiceChannelName = (typeof ServiceChannels)[keyof typeof ServiceChannels];

/**
 * Electron IPC 频道名。仅在 preload ↔ main 之间使用。
 *
 * 与 `ServiceChannels` 分开命名空间：这些是平台操作（窗口、菜单、托盘），
 * 不是业务服务，也不走 JSON-RPC。
 */
export const PlatformChannels = {
  HostPort: "vela:host-port",
  WindowMinimize: "vela:window-minimize",
  WindowMaximizeToggle: "vela:window-maximize-toggle",
  WindowClose: "vela:window-close",
  WindowStateChanged: "vela:window-state-changed",
} as const;

export type PlatformChannelName = (typeof PlatformChannels)[keyof typeof PlatformChannels];

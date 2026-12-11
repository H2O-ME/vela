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
  Attachment: "attachment",
  Git: "git",
  Terminal: "terminal",
  App: "app",
  Mcp: "mcp",
  Skills: "skills",
  Subagents: "subagents",
  ModelsCatalog: "models-catalog",
  /** 插件市场（照 ZCode `ServiceChannels.Plugins`）；Vela 恒返回退役总览。 */
  Plugins: "plugins",
} as const;

export type ServiceChannelName =
  (typeof ServiceChannels)[keyof typeof ServiceChannels];

/**
 * Electron IPC 频道名。仅在 preload ↔ main 之间使用。
 *
 * 与 `ServiceChannels` 分开命名空间：这些是平台操作（窗口、菜单、托盘），
 * 不是业务服务，也不走 JSON-RPC。
 *
 * 只声明**真实存在**的通道。曾经这里放着 WindowMinimize / WindowMaximizeToggle /
 * WindowClose / WindowStateChanged 四个从未实现的通道，而真正的
 * pick-directory / get-theme / host-exited / service-port 反而写在
 * main 与 preload 的字面量里 —— 契约与实际完全颠倒。
 */
export const PlatformChannels = {
  PickDirectory: "vela:pick-directory",
  GetTheme: "vela:get-theme",
  HostExited: "vela:host-exited",
  GetApprovalAlerts: "vela:get-approval-alerts",
  SetApprovalAlerts: "vela:set-approval-alerts",
  ApprovalActivationReady: "vela:approval-activation-ready",
  ApprovalActivated: "vela:approval-activated",
  ApprovalActivationHandled: "vela:approval-activation-handled",
  ServicePort: "vela:service-port",
  /**
   * renderer → preload 的就绪信号，用于交付 ServicePort。
   *
   * Host 在窗口加载前就可能 ready；主进程投递端口时页面的 `message` 监听尚未
   * 注册，port 会被直接丢弃。preload 先缓冲端口，收到该信号后再转交。
   */
  ServicePortReady: "vela:service-port-ready",
  /** 自绘窗控（Windows/Linux）：最小化、最大化切换、关闭与状态查询。 */
  WindowMinimize: "vela:window-minimize",
  WindowToggleMaximize: "vela:window-toggle-maximize",
  WindowClose: "vela:window-close",
  WindowGetState: "vela:window-get-state",
  WindowStateChanged: "vela:window-state-changed",
  /** 原生文件动作：在文件管理器中显示 / 用默认程序打开（用户主动触发）。 */
  ShowItemInFolder: "vela:show-item-in-folder",
  OpenPath: "vela:open-path",
} as const;

export type PlatformChannelName =
  (typeof PlatformChannels)[keyof typeof PlatformChannels];

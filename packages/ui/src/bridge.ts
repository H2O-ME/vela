/**
 * renderer 侧的平台桥接契约。
 *
 * 只暴露 renderer 真正需要的原生能力。刻意保持极小面：
 * 每个新增方法都是一个新的攻击面与一处需要审计的权限边界。
 *
 * 文件系统、Git、终端等能力一律经 RPC 走 Host——它们需要权限裁决，
 * 而 contextBridge 暴露的方法无法被权限系统拦截。
 */
export interface VelaBridge {
  /** 打开目录选择器；用户取消时返回 null。 */
  pickDirectory(): Promise<string | null>;
  /** 当前主题，供首屏避免闪烁。 */
  getTheme(): Promise<"light" | "dark">;
  platform: string;
}

/** Host 进程生命周期事件。 */
export interface VelaHostEvents {
  onExited(handler: (payload: { code: number }) => void): () => void;
}

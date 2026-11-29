import { ServiceChannels } from "@vela/shared";
import type { Event } from "@vela/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 终端服务契约。
 *
 * 布局照 ZCode `packages/services/src/terminal/terminal.ts`：
 * interface 与同名 const 同文件。
 *
 * 终端输出走 `Event`（照 ZCode 的 `onDidChangeXxx` 惯例），
 * 不走 notification：有人订阅才启动/转发，最后一个订阅者离开就停。
 */
export interface ITerminalService {
  create(input: { rootPath: string; cols: number; rows: number }): Promise<{
    terminalId: string;
    /** 实际使用的 shell 路径（ZCode create 返回 shell 同职责），UI 据此显示 tab 标签。 */
    shell: string;
  }>;
  write(input: { terminalId: string; data: string }): Promise<{ ok: true }>;
  resize(input: {
    terminalId: string;
    cols: number;
    rows: number;
  }): Promise<{ ok: true }>;
  dispose(input: { terminalId: string }): Promise<{ ok: true }>;

  /** 终端输出流。`terminalId` 由动态事件参数给出。 */
  onDynamicTerminalData(params: {
    terminalId: string;
  }): Event<{ data: string }>;
  /** 终端退出。 */
  onDynamicTerminalExit(params: {
    terminalId: string;
  }): Event<{ exitCode: number | null }>;
}

export const ITerminalService = createServiceDescriptor<ITerminalService>(
  ServiceChannels.Terminal,
);

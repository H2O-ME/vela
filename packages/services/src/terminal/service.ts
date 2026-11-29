import type { Event } from "@vela/rpc";
import type { ITerminalService } from "#src/terminal/contract.js";
import type { TerminalService } from "#src/terminal-service.js";

/**
 * TerminalService 实现（服务层）。
 *
 * 输出/退出走 `onDynamicXxx(params): Event<T>`——与 ZCode 一致：
 * `ProxyChannel` 把 `onDynamic*` 映射成需要参数的 `listen`，
 * 客户端退订时服务端自动摘掉监听器。
 */
export class TerminalServiceImpl implements ITerminalService {
  constructor(private readonly terminal: TerminalService) {}

  async create(input: {
    rootPath: string;
    cols: number;
    rows: number;
  }): Promise<{ terminalId: string; shell: string }> {
    return this.terminal.create(input);
  }

  async write(input: {
    terminalId: string;
    data: string;
  }): Promise<{ ok: true }> {
    this.terminal.write(input.terminalId, input.data);
    return { ok: true };
  }

  async resize(input: {
    terminalId: string;
    cols: number;
    rows: number;
  }): Promise<{ ok: true }> {
    this.terminal.resize(input.terminalId, input.cols, input.rows);
    return { ok: true };
  }

  async dispose(input: { terminalId: string }): Promise<{ ok: true }> {
    this.terminal.dispose(input.terminalId);
    return { ok: true };
  }

  onDynamicTerminalData(params: {
    terminalId: string;
  }): Event<{ data: string }> {
    // 领域层的事件载荷是裸字符串（就数据本身），这里包成对象：
    // RPC 事件承载 JSON 对象更易扩展（将来要加 seq 或 stream 字段时不必改通道）。
    const source = this.terminal.onData(params.terminalId);
    return (listener) => source((data) => listener({ data }));
  }

  onDynamicTerminalExit(params: {
    terminalId: string;
  }): Event<{ exitCode: number | null }> {
    return this.terminal.onExit(params.terminalId);
  }
}

import { ProxyChannel, type CancellationToken, type IChannelServer, type IServerChannel } from "@vela/rpc";
import type { ServiceDescriptor } from "#src/descriptors.js";

/**
 * 结构化校验器契约（鸭子类型，刻意不依赖 zod）。
 *
 * 只要求 `parse(input): output`，失败时抛错。
 * Zod schema 天然满足；任何同构的校验库都能接入。
 *
 * 与 ZCode 的差异：ZCode 的 renderer 是自家构建产物，靠二进制协议 + 类型把关；
 * Vela 的 Host 面向不可信 renderer（可能被注入脚本），
 * 因此在频道边界做运行期校验是必需的补充，而不是替代类型。
 */
export interface SchemaLike<T = unknown> {
  parse(input: unknown): T;
}

export type MethodValidators = Record<
  string,
  { params?: SchemaLike; result?: SchemaLike }
>;

/**
 * ServiceCollection —— 服务注册中心。
 *
 * 逐字对齐 ZCode `packages/services/src/collection.ts`，并加一层可选校验。
 *
 * 服务端用它登记服务实例，并**自动**把它们暴露到 ChannelServer。
 * 手写 `server.registerChannel(name, ...)` 的问题是：新增服务时新增一处，
 * 删除服务时忘了删这一处，都不会有任何编译期提示。用集合统一暴露则
 * "注册了但没暴露"不可能发生。
 *
 * ```ts
 * const services = new ServiceCollection()
 *   .register(IProjectService, projectService, { add: { params: projectAddParams } })
 *   .register(ISessionService, sessionService);
 * services.exposeOnChannelServer(channelServer);
 * ```
 */
export class ServiceCollection {
  private readonly _services = new Map<string, unknown>();
  private readonly _validators = new Map<string, MethodValidators>();

  register<T>(
    descriptor: ServiceDescriptor<T>,
    instance: T,
    validators: MethodValidators = {},
  ): this {
    this._services.set(descriptor.channelName, instance);
    if (Object.keys(validators).length > 0) {
      this._validators.set(descriptor.channelName, validators);
    }
    return this;
  }

  get<T>(descriptor: ServiceDescriptor<T>): T {
    const instance = this._services.get(descriptor.channelName);
    if (!instance) {
      throw new Error("Service not registered: " + descriptor.channelName);
    }
    return instance as T;
  }

  getOptional<T>(descriptor: ServiceDescriptor<T>): T | undefined {
    return this._services.get(descriptor.channelName) as T | undefined;
  }

  /**
   * 把所有已登记的服务暴露为 channel。
   *
   * `overrides` 用于"同一频道在特定连接上换成受限实现"（ZCode 用它给手机端
   * 只发布只读方法）。Vela 当前不需要，但保留入口，避免将来为了一个受限视图
   * 去绕开集合、手工注册一条旁路。
   */
  exposeOnChannelServer(
    server: IChannelServer,
    overrides: ReadonlyMap<string, unknown> = new Map(),
  ): void {
    for (const [channelName, instance] of this._services) {
      const selected = overrides.get(channelName) ?? instance;
      const channel = ProxyChannel.fromService(selected as Record<string, unknown>);
      const validators = this._validators.get(channelName);
      server.registerChannel(
        channelName,
        validators ? withValidators(channel, validators) : channel,
      );
    }
  }

  /** 已登记的频道名，用于装配期断言与测试。 */
  channelNames(): string[] {
    return [...this._services.keys()];
  }
}

/**
 * 在频道边界套一层校验。
 *
 * 放在这里而不是每个服务实现里：服务实现只关心业务，校验是协议关注点；
 * 而且只在 `call` 上做——`listen` 的参数是订阅键（如 sessionId），
 * 由服务自己校验更合适（它才知道订阅是否合法）。
 */
function withValidators<TContext>(
  channel: IServerChannel<TContext>,
  validators: MethodValidators,
): IServerChannel<TContext> {
  return {
    listen: (ctx, event, arg) => channel.listen(ctx, event, arg),
    call: async <T>(ctx: TContext, command: string, arg?: unknown, token?: CancellationToken) => {
      const rules = validators[command];
      const params = rules?.params ? rules.params.parse(arg ?? {}) : arg;
      const result: unknown = await channel.call<T>(ctx, command, params, token);
      return (rules?.result ? rules.result.parse(result) : result) as T;
    },
  };
}

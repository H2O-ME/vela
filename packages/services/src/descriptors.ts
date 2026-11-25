/**
 * ServiceDescriptor —— 以频道名称标识服务并通过泛型关联类型。
 *
 * 逐字对齐 ZCode `packages/services/src/descriptors.ts`。
 *
 * 利用 TypeScript 允许同名 interface + const（类型和值在不同命名空间）的特性，
 * 让调用方使用同一个名称引用服务类型和运行时描述符。
 *
 * ```ts
 * export interface IProjectService { list(): Promise<Project[]> }
 * export const IProjectService = createServiceDescriptor<IProjectService>(ServiceChannels.Project);
 * ```
 *
 * 收益：RPC 注册与调用都不再依赖字符串字面量。`IProjectService.channelName`
 * 是唯一真相来源；而裸字符串 "project" 在任何一侧拼错都只会在运行时暴露。
 *
 * 注意：频道名的定义**不**在这里——它在 `@vela/shared` 的 `ServiceChannels`，
 * 因为 client 需要频道名组装代理，而 client 不应该依赖服务实现。
 */

export interface ServiceDescriptor<T> {
  readonly channelName: string;
  /** Phantom type —— 仅用于类型推断，运行时不存在。 */
  readonly _brand?: T;
}

export function createServiceDescriptor<T>(channelName: string): ServiceDescriptor<T> {
  return { channelName };
}

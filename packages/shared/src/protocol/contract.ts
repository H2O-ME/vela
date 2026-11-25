import type { z } from "zod";

/**
 * 契约定义：每个方法声明 params 与 result 两个 Zod schema。
 * schema 是唯一事实来源 —— 服务端用它校验入参、客户端用它推导类型，
 * 因此"类型对了但运行时炸了"这类错配在边界上就被挡住。
 */
export interface MethodDef<P extends z.ZodTypeAny = z.ZodTypeAny, R extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly params: P;
  readonly result: R;
}

export type MethodMap = Record<string, MethodDef>;

export function method<P extends z.ZodTypeAny, R extends z.ZodTypeAny>(
  params: P,
  result: R,
): MethodDef<P, R> {
  return { params, result };
}

export type ParamsOf<M> = M extends MethodDef<infer P, z.ZodTypeAny> ? z.infer<P> : never;
export type ResultOf<M> = M extends MethodDef<z.ZodTypeAny, infer R> ? z.infer<R> : never;

/** 把嵌套服务表展平为 "service.method" 键，并保留精确类型。 */
export type FlattenMethods<T extends Record<string, MethodMap>> = {
  [S in keyof T & string]: {
    [M in keyof T[S] & string]: T[S][M];
  };
};

export type MethodKey<T extends Record<string, MethodMap>> = {
  [S in keyof T & string]: `${S}.${keyof T[S] & string}`;
}[keyof T & string];

export type ParamsAt<T extends Record<string, MethodMap>, K extends string> = K extends `${infer S}.${infer M}`
  ? S extends keyof T
    ? M extends keyof T[S]
      ? ParamsOf<T[S][M]>
      : never
    : never
  : never;

export type ResultAt<T extends Record<string, MethodMap>, K extends string> = K extends `${infer S}.${infer M}`
  ? S extends keyof T
    ? M extends keyof T[S]
      ? ResultOf<T[S][M]>
      : never
    : never
  : never;

export function defineMethods<T extends MethodMap>(methods: T): T {
  return methods;
}

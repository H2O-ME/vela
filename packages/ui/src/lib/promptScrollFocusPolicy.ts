import type { InputRouting } from "@vela/shared";

/**
 * 发送后是否应把时间线拉回最新（照 ZCode `v4/promptScrollFocusPolicy.ts`）。
 *
 * 只有"这条消息会立刻开始新一轮"才抢阅读位置：
 * - `startNow`（空闲直发 / 修饰键抢占）：用户马上要看到自己这轮的输出；
 * - 入队（enqueue）不抢：队列项还没进对话，强行贴底会让正在读历史的人被拽走。
 * Vela 没有 guide / reject / choice 三条路由（无 steer），非 startNow 一律不抢。
 */
export function shouldFocusTimelineAfterSend(input: {
  routingMode: InputRouting["mode"];
}): boolean {
  return input.routingMode === "startNow";
}

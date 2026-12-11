import { useEffect, useState } from "react";

/**
 * 全局共享秒钟时钟（照 ZCode 各处 1s ticker 的收敛口径）。
 *
 * 原先五处运行中计时各自 `setInterval(1000)`：同屏多行时，
 * 每秒产生 N 次互不相干的 tick 与渲染。现在所有消费者共用
 * 一个定时器——窗口隐藏时暂停（document.hidden 不再无意义滴答），
 * 回到前台立即补一拍校正。
 *
 * 模块级单例：第一个订阅者建表（创建定时器），最后一个退订
 * 即清表。显式 `start` 的 initial 值保证挂载即对齐当前时间，
 * 不用等一秒后的第一拍。
 */
let timer: number | null = null;
let listeners = new Set<() => void>();
let tickHandler: (() => void) | null = null;

const TICK_MS = 1000;

function broadcastTick(): void {
  for (const listener of listeners) listener();
}

function startTimer(): void {
  if (timer !== null) return;
  // 用全局定时器（浏览器 window / Node 均可）：测试环境无 window，
  // 而真实代码路径始终在渲染进程内运行，两者行为一致。
  timer = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    broadcastTick();
  }, TICK_MS) as unknown as number;
}

function stopTimer(): void {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}

function ensureVisibilityListener(): void {
  if (tickHandler !== null || typeof document === "undefined") return;
  tickHandler = () => {
    if (!document.hidden) broadcastTick();
  };
  document.addEventListener("visibilitychange", tickHandler);
}

function removeVisibilityListenerIfIdle(): void {
  if (listeners.size > 0 || tickHandler === null) return;
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", tickHandler);
  }
  tickHandler = null;
}

/**
 * 手动推进一拍（仅测试用）：真实定时器路径本身有 1s 间隔，
 * 测试用它验证「共享单定时器、多订阅者各收到一拍」而不必等 1 秒。
 */
export function tickSecondClockForTest(): void {
  broadcastTick();
}

/** 订阅秒钟滴答；返回退订函数。 */
export function subscribeSecondClock(listener: () => void): () => void {
  listeners.add(listener);
  startTimer();
  ensureVisibilityListener();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopTimer();
      removeVisibilityListenerIfIdle();
    }
  };
}

/**
 * 每秒返回当前时间戳的 hook。`enabled=false` 时不订阅、
 * 返回挂载时的 `Date.now()`（静止界面不产生重渲染）；
 * 启用期间随共享时钟每秒更新一次。
 */
export function useSecondClock(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    return subscribeSecondClock(() => setNow(Date.now()));
  }, [enabled]);
  return now;
}

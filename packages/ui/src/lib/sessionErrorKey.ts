import type { SessionErrorInfo } from "@vela/shared";

/**
 * 会话错误指纹（照 ZCode `SessionPane.createSessionErrorKey`）。
 *
 * `control.lastError` 是投影事实：关闭横幅不能改投影，只能记录指纹，
 * 否则下一次 render 会把同一条错误立刻顶回来。键覆盖 sessionId + code +
 * at + message + detail，新错误（任意字段变化）仍会展示。
 */
export function createSessionErrorKey(
  sessionId: string | null | undefined,
  error: SessionErrorInfo,
): string {
  return [
    sessionId?.trim() || "draft",
    error.code,
    error.at,
    error.message,
    error.detail ?? "",
  ].join(":");
}

import { useCallback, useEffect, useRef } from "react";
import { ArrowUp, Square } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { cn } from "../lib/cn.js";

/**
 * 输入区（composer）。
 *
 * 设计要点：
 * - 自增高 textarea，最多 12 行；超过后滚动，避免长提示词把时间线挤出视野。
 * - Enter 发送、Shift+Enter 换行（桌面 AI 工具的既定习惯）。
 * - 运行时按钮变成"停止"，而不是禁用——用户需要随时能中断，这是 Agent 工作台的
 *   基本预期。禁用会让用户以为卡死。
 */
export function Composer() {
  const text = useVelaStore((state) => state.composerText);
  const setText = useVelaStore((state) => state.setComposerText);
  const sendMessage = useVelaStore((state) => state.sendMessage);
  const cancelRun = useVelaStore((state) => state.cancelRun);
  const running = useVelaStore((state) => state.sessionStatus === "running");
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const pendingPermission = useVelaStore((state) => state.pendingPermission);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const disabled = !sessionId || pendingPermission !== null;

  const resize = useCallback(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = Math.min(element.scrollHeight, 12 * 21 + 16) + "px";
  }, []);

  useEffect(() => {
    resize();
  }, [text, resize]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, [sessionId]);

  async function submit() {
    const value = text.trim();
    if (value.length === 0 || disabled) return;
    await sendMessage(value);
  }

  return (
    <div className="flex-none px-6 pb-5 pt-2">
      <div className="mx-auto w-full max-w-3xl">
        <div
          className={cn(
            "flex flex-col gap-1.5 rounded-xl border bg-[var(--color-input)] p-2 transition-colors",
            "border-[var(--color-input-border)] focus-within:border-[var(--color-input-border-focus)]",
            "shadow-[var(--shadow-composer)]",
          )}
        >
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
            rows={1}
            placeholder={sessionId ? "Describe a task, or ask about this project" : "Create a session to begin"}
            disabled={disabled}
            className={cn(
              "max-h-[268px] w-full resize-none bg-transparent px-1.5 py-1 text-ui-base leading-relaxed",
              "text-[var(--color-foreground)] placeholder:text-[var(--color-foreground-faint)]",
              "outline-none disabled:opacity-50",
            )}
          />

          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-ui-xs text-[var(--color-foreground-faint)]">
              {pendingPermission
                ? "Waiting for your approval"
                : "Enter to send · Shift+Enter for newline"}
            </span>
            {running ? (
              <Button
                variant="secondary"
                size="icon"
                title="Stop"
                onClick={() => void cancelRun()}
              >
                <Square className="size-3 fill-current" strokeWidth={0} />
              </Button>
            ) : (
              <Button
                variant="primary"
                size="icon"
                title="Send"
                disabled={disabled || text.trim().length === 0}
                onClick={() => void submit()}
              >
                <ArrowUp className="size-4" strokeWidth={2.2} />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

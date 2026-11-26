import { useCallback, useEffect, useRef } from "react";
import { ArrowUp, Square } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { ComposerWorkspaceHeader } from "./ComposerWorkspaceHeader.js";
import { ComposerModelMenu } from "./ComposerModelMenu.js";
import { ComposerPermissionMenu } from "./ComposerPermissionMenu.js";

/**
 * 输入区（composer）。
 *
 * 设计要点：
 * - 自增高 textarea，最多 12 行；超过后滚动，避免长提示词把时间线挤出视野。
 * - Enter 发送、Shift+Enter 换行（桌面 AI 工具的既定习惯）。
 * - 运行时按钮变成"停止"，而不是禁用——用户需要随时能中断，这是 Agent 工作台的
 *   基本预期。禁用会让用户以为卡死。
 *
 * 草稿态（`draftHeader`）对齐 ZCode `ConversationComposer`：
 * 外层 `rounded-2xl bg-surface p-1.5`，顶部是项目/分支栏，下面是白底输入卡。
 */
export function Composer({
  className,
  contentClassName,
  draftHeader = false,
}: {
  /** 外层留白容器；草稿 hero 会把它改成 w-full 并自己控制宽度。 */
  className?: string;
  /** 内容列宽度（默认 max-w-3xl）；hero 传入 max-w-2xl 与问候语对齐。 */
  contentClassName?: string;
  /** 草稿首页：渲染项目/分支栏与浅色外卡。 */
  draftHeader?: boolean;
}) {
  const text = useVelaStore((state) => state.composerText);
  const setText = useVelaStore((state) => state.setComposerText);
  const sendMessage = useVelaStore((state) => state.sendMessage);
  const cancelRun = useVelaStore((state) => state.cancelRun);
  // 控制面是唯一权威：`canStop` 来自会话快照/状态补丁，不靠字符串比较猜测。
  const canStop = useVelaStore((state) => state.control.canStop);
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const awaitingApproval = useVelaStore((state) => state.pendingInteractions.length > 0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const disabled = !sessionId || awaitingApproval;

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

  // 外壳对齐 ZCode `ChatPromptEditor`：rounded-2xl + 0.5px 边框 + 输入面底色，
  // hover/focus 渐进加深边框、focus 换输入面底色；投影用 composer-soft（默认主题为 0）。
  const editor = (
    <div
      className={cn(
        "relative flex flex-col gap-3 overflow-hidden rounded-2xl border-[0.5px] border-[var(--color-input-border)] bg-[var(--color-input)] p-3",
        "shadow-[var(--shadow-composer-soft)] transition-colors",
        "hover:border-[var(--color-input-border-hover)]",
        "focus-within:border-[var(--color-input-border-focused)]! focus-within:bg-[var(--color-input-focused)]",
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
        placeholder={
          sessionId ? t("chat.placeholder.newTask") : t("chat.placeholder.noSession")
        }
        disabled={disabled}
        className={cn(
          "max-h-[268px] w-full resize-none bg-transparent px-1 py-0.5 text-ui-base leading-relaxed",
          "text-[var(--color-foreground)] placeholder:text-[var(--color-foreground-subtlest)]",
          "outline-none disabled:opacity-50",
        )}
      />

      {/* 工具栏对齐 ZCode ChatPromptEditor：leading 是权限模式切换，
          trailing 右对齐（模型 / 发送）。 */}
      <div className="flex items-end gap-3">
        <div className="flex min-w-0 flex-1 items-center">
          <ComposerPermissionMenu />
        </div>
        <div className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
          <ComposerModelMenu />
          {canStop ? (
            <Button
              variant="secondary"
              size="icon"
              title={t("chat.stop")}
              aria-label={t("chat.stop")}
              className="rounded-full"
              onClick={() => void cancelRun()}
            >
              <Square className="size-3 fill-current" strokeWidth={0} />
            </Button>
          ) : (
            <Button
              variant="primary"
              size="icon"
              title={t("chat.send")}
              aria-label={t("chat.send")}
              disabled={disabled || text.trim().length === 0}
              className="rounded-full bg-[var(--color-brand)] text-ui-base text-[var(--color-foreground-inverse)] hover:bg-[var(--color-brand)]/80 hover:opacity-100"
              onClick={() => void submit()}
            >
              <ArrowUp className="size-4" strokeWidth={2.2} />
            </Button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className={cn("w-full flex-none", !draftHeader && "px-6 pb-5 pt-2", className)}>
      <div className={cn("mx-auto w-full max-w-3xl", contentClassName)}>
        {draftHeader ? (
          // 对齐 ZCode `ConversationComposer` 的草稿壳：`rounded-2xl bg-surface shadow-xl/5`
          // 本身没有内边距，只有 contextHeader 行有 p-1.5；编辑器与外壳四边齐平，
          // 灰色 surface 只作为顶部项目/分支栏的底色。给外壳再加一层 p-1.5 会在
          // 白色输入卡四周多出一圈灰边，和 ZCode 的双层卡片视觉不一致。
          <div className="rounded-2xl bg-[var(--color-surface)] shadow-xl/5">
            <div className="relative z-10 flex min-w-0 flex-wrap items-center gap-0 p-1.5">
              <ComposerWorkspaceHeader />
            </div>
            {editor}
          </div>
        ) : (
          editor
        )}
      </div>
    </div>
  );
}
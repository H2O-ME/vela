import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  FileText,
  LoaderCircle,
  Pencil,
  Plus,
  Square,
  X,
} from "lucide-react";
import { formatAttachmentSize } from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { selectComposerText, selectQueueEditing } from "../store/selectors.js";
import { composerScopeKey } from "../lib/composerDrafts.js";
import { resolveChatPlaceholderKey } from "../lib/chatPlaceholder.js";
import { parseAppSlashCommandInput } from "../lib/composerSlashCommands.js";
import {
  appendPromptHistoryEntry,
  navigatePromptHistory,
  readPromptHistory,
  writePromptHistory,
} from "../lib/promptHistory.js";
import { shouldIgnoreEscapeForStopGeneration } from "../lib/escapeStop.js";
import { shouldFocusTimelineAfterSend } from "../lib/promptScrollFocusPolicy.js";
import { timelineScrollRequests } from "../lib/timelineScrollRequests.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import { useSecondClock } from "../lib/secondClock.js";
import { Button } from "./ui/button.js";
import { cn } from "../lib/cn.js";
import { CONVERSATION_CONTENT_WIDTH_CLASS_NAME } from "../lib/conversationLayout.js";
import { t } from "../i18n/messages.js";
import { ComposerWorkspaceHeader } from "./ComposerWorkspaceHeader.js";
import { ComposerYoloConfirmation } from "./ComposerYoloConfirmation.js";
import { ComposerModelMenu } from "./ComposerModelMenu.js";
import { ComposerThoughtLevelControl } from "./ComposerThoughtLevelControl.js";
import { ComposerPermissionMenu } from "./ComposerPermissionMenu.js";
import { ComposerContextUsage } from "./ComposerContextUsage.js";
import { useComposerAssist } from "./ComposerAssist.js";
import { useAppSlashCommands } from "./useAppSlashCommands.js";
import { useComposerAttachments } from "./useComposerAttachments.js";
import { useToolbarShortcuts } from "./useToolbarShortcuts.js";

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
  onOpenSettings,
}: {
  /** 外层留白容器；草稿 hero 会把它改成 w-full 并自己控制宽度。 */
  className?: string;
  /** 内容列宽度（默认使用与时间线相同的 @container/conversation 断点）；草稿 hero 传 max-w-2xl。 */
  contentClassName?: string;
  /** 草稿首页：渲染项目/分支栏与浅色外卡。 */
  draftHeader?: boolean;
  /** `/settings` 斜杠命令的落点（ZCode AppSlashCommand 同构：本地 UI 动作）。 */
  onOpenSettings?(): void;
}) {
  const text = useVelaStore(selectComposerText);
  const setText = useVelaStore((state) => state.setComposerText);
  const sendMessage = useVelaStore((state) => state.sendMessage);
  const cancelRun = useVelaStore((state) => state.cancelRun);
  // 控制面是唯一权威：`canStop` 来自会话快照/状态补丁，不靠字符串比较猜测。
  const canStop = useVelaStore((state) => state.control.canStop);
  // Host 权威输入路由：运行中提交 = 入队（ZCode `inputRouting.mode`）。
  const routingMode = useVelaStore((state) => state.inputRouting.mode);
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const sessionLoading = useVelaStore((state) => state.sessionLoading);
  const awaitingApproval = useVelaStore(
    (state) => state.pendingInteractions.length > 0,
  );
  // 输入历史作用域沿用 composer 草稿的 scope（session:<id> / draft:<projectId>）。
  const historyScope = useVelaStore((state) => composerScopeKey(state));
  // 队列编辑态（ZCode editQueueItem 的单窗口简化）：发送 = 原地替换队列项。
  const queueEditing = useVelaStore(selectQueueEditing);
  const cancelQueueEdit = useVelaStore((state) => state.cancelQueueEdit);
  // 布尔选择器只在 0↔n 之间翻转时触发重渲染，不会随流式 delta 抖动。
  const hasHistory = useVelaStore((state) => state.totalCount > 0);
  // 运行中轮的起点（最近一个 running turnHeader）：placeholder 显示"工作中 N"。
  // 返回原始值，只在跨轮/轮状态变化时才重渲染。
  const runningStartedAt = useVelaStore((state) => {
    for (let index = state.rows.length - 1; index >= 0; index -= 1) {
      const row = state.rows[index];
      if (row?.kind === "turnHeader")
        return row.state === "running" ? row.startedAt : null;
    }
    return null;
  });
  // @ 文件引用的索引根：活动项目的 rootPath（草稿态也有项目）。
  const activeRootPath = useVelaStore(
    (state) =>
      state.projects.find((project) => project.id === state.activeProjectId)
        ?.rootPath ?? null,
  );

  // 运行中 elapsed 跟共享秒钟时钟（lib/secondClock）：窗口隐藏退让、
  // 多行共用一个定时器，不再每行各建一个 1s interval。
  const secondNow = useSecondClock(runningStartedAt !== null);
  const elapsedMs =
    runningStartedAt === null
      ? null
      : Math.max(0, secondNow - runningStartedAt);

  // Esc 停止本轮（ZCode `SessionPane` + `composer/escapeStop`）：弹窗/菜单
  // 打开时同一事件先被浮层消费，必须忽略，否则"关闭弹窗"会误停生成。
  useEffect(() => {
    if (!canStop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (shouldIgnoreEscapeForStopGeneration(event)) return;
      event.preventDefault();
      void cancelRun();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canStop, cancelRun]);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 对齐 ZCode 草稿页：没有会话时只要选中了项目就能输入，首次发送才落任务。
  const canCompose = Boolean(sessionId || activeProjectId);
  // 工具栏快捷键（Ctrl/Cmd+M 模型 / +Shift+M 模式 / +T 思考档位）；
  // 没有可编辑目标时禁用，避免草稿无项目时弹出模型菜单。
  const toolbar = useToolbarShortcuts(canCompose);
  // 已选会话但快照未到时禁用输入：此时 control / pendingInteractions 还不可信，
  // 提前发送可能把消息写进一个正在运行、但界面还不知道的任务。
  const disabled = !canCompose || (Boolean(sessionId) && sessionLoading);
  // 阻塞交互（审批等）隐藏编辑器但保持挂载（ZCode ConversationComposer 同款）：
  // aria-hidden + display:none 保住草稿与编辑器内部状态，审批条上方仍有入口。
  // 队列面板是 bottomDock 的兄弟节点，不受影响——"阻塞交互只隐藏编辑器、队列仍可管理"。
  const blockedByInteraction = awaitingApproval;

  // App 层斜杠命令（ZCode `AppSlashCommand` 同构）：命令表在
  // useAppSlashCommands.ts（含 `/expert` 的子命令解析），这里只消费。
  const slashCommands = useAppSlashCommands({ onOpenSettings });

  // 添加上上下文 / @ 文件 / / 斜杠命令共用一套建议面板（ZCode PromptActionMenu + MentionPanel）。
  // 「附件」是 + 菜单「添加」分区的动作项：选中后打开文件选择，上传走附件服务。
  const attachments = useComposerAttachments({ disabled });
  const assist = useComposerAssist({
    setText,
    textareaRef,
    rootPath: activeRootPath,
    projectId: activeProjectId,
    slashCommands,
    attachmentAction: {
      label: t("chat.composer.attachment"),
      onSelect: attachments.openPicker,
    },
    disabled,
  });

  // 输入历史（ZCode promptHistory）：按 scope 记忆已发送输入，上/下键回溯。
  const [historyEntries, setHistoryEntries] = useState<readonly string[]>([]);
  const historyIndexRef = useRef<number | null>(null);
  useEffect(() => {
    historyIndexRef.current = null;
    setHistoryEntries(historyScope ? readPromptHistory(historyScope) : []);
  }, [historyScope]);
  // 对齐 ZCode `showStopControl = canStop && !hasDraftToSubmit`：
  // 运行中空草稿显示停止；一旦有文本或附件，主按钮变回发送（入队），
  // 否则用户想在当前轮结束后追加内容时找不到入口。
  const hasDraft = text.trim().length > 0 || attachments.hasAttachments;
  const showStop = canStop && !hasDraft;

  const resize = useCallback(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";    element.style.height = Math.min(element.scrollHeight, 12 * 21 + 16) + "px";
  }, []);

  useEffect(() => {
    resize();
  }, [text, resize]);

  useEffect(() => {
    // 切会话/恢复连接时的自动聚焦不能抢走浮层内的焦点：
    // 用户可能正在确认框、菜单或弹层里操作，抢焦点会触发外部点击关闭浮层。
    // ZCode `ConversationComposer` 的 focus intent 同样跳过 dialog/popover。
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active.closest(
        '[role="dialog"], [role="menu"], [data-slot="popover-content"]',
      )
    ) {
      return;
    }
    textareaRef.current?.focus();
    // 切会话/项目时触发面板与已暂存附件属于上一个草稿的输入状态，必须随上下文一起收起。
    assist.close();
    attachments.clearAll();
    // assist.close / clearAll 每次渲染都是新引用，这里只跟随上下文变化执行。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId, sessionId]);

  async function submit(options?: { startNow?: boolean }) {
    const value = text.trim();
    // 运行中允许提交：Host 按 inputRouting 入队，turn 结束后自动续跑。
    // 附件可脱离文本发送（ZCode 同款）；上传未完成时不允许提交，
    // 否则发出去的行引用不到文件内容（ZCode prepareForSend 的二次门禁同义）。
    const attachmentRefs = queueEditing ? [] : attachments.readyRefs();
    if ((value.length === 0 && attachmentRefs.length === 0) || disabled) return;
    if (!queueEditing && attachments.uploading) return;
    // 带参数的命令（ZCode `/expert [status|resume|stop|<task>]`）在提交路径解析：
    // `/` 面板只覆盖命令 token，参数是在 token 之后继续输入的；不拦截的话
    // `/expert 任务` 会被当成普通消息发进对话。
    if (!queueEditing) {
      const appCommand = parseAppSlashCommandInput(value, slashCommands);
      if (appCommand) {
        assist.close();
        const consumed = await appCommand.command.run(appCommand.args);
        // 启动失败时保留草稿，用户可以直接重试；成功（或命令本身无副作用）才清空。
        if (consumed !== false) setText("");
        return;
      }
    }
    assist.close();
    // 修饰键反转投递（ZCode `followupModeSettings.resolveOppositeFollowupDelivery`）：
    // Vela 是 queue 模式，反向 = startNow 抢占当前轮立即发送（队列保留）。
    // 空闲时反向与普通发送同义，直接走权威路由。
    const startNow = options?.startNow === true && routingMode === "enqueue";
    const accepted = await sendMessage(value, {
      ...(startNow ? { requestedDelivery: "startNow" as const } : {}),
      ...(attachmentRefs.length > 0 ? { attachments: attachmentRefs } : {}),
    });
    if (!accepted) return;
    // 发送后回到最新（ZCode `promptScrollFocusPolicy`）：直发会立刻产生新一轮，
    // 用户要看到自己这条的输出；入队不抢阅读位置（队列项还不是对话内容）。
    if (
      !queueEditing &&
      shouldFocusTimelineAfterSend({
        routingMode: startNow ? "startNow" : routingMode,
      })
    ) {
      timelineScrollRequests.request();
    }
    // 附件发送成功后清空已就绪项；队列编辑只替换文本，附件保持待发。
    if (!queueEditing) attachments.clearSent(attachmentRefs);
    // 历史只记"发送"，不记队列编辑（编辑替换的是已排队的旧文本）；空文本不记。
    if (!queueEditing && historyScope && value.length > 0) {
      const next = appendPromptHistoryEntry(historyEntries, value);
      setHistoryEntries(next);
      writePromptHistory(historyScope, next);
      historyIndexRef.current = null;
    }
  }

  // 外壳对齐 ZCode `ChatPromptEditor`：rounded-2xl + 0.5px 边框 + 输入面底色，
  // hover/focus 渐进加深边框、focus 换输入面底色；投影用 composer-soft（默认主题为 0）。
  const editor = (
    <div className="relative">
      {/* 建议面板锚定在输入卡上沿（ZCode Popover side=top）：整宽、位于编辑器之上。 */}
      {assist.panel ? (
        <div className="absolute inset-x-0 bottom-full z-30">
          {assist.panel}
        </div>
      ) : null}
      <div
        className={cn(
          // 外壳类与 ZCode ChatPromptEditor 逐字对齐（无 backdrop-blur：
          // bg-input 是不透明面，内容从 dock 卡片后经过时直接被遮住）。
          "relative flex flex-col gap-3 overflow-hidden rounded-2xl border-[0.5px] border-[var(--color-input-border)] bg-[var(--color-input)] p-3",
          "shadow-[var(--shadow-composer-soft)] transition-colors",
          "hover:border-[var(--color-input-border-hover)]",
          "focus-within:border-[var(--color-input-border-focused)]! focus-within:bg-[var(--color-input-focused)]",
        )}
        onDragOver={(event) => {
          // 文件拖进 composer 即作为附件（ZCode enableExternalFileDrop 同语义）。
          if (Array.from(event.dataTransfer.types).includes("Files")) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }
        }}
        onDrop={(event) => {
          if (event.dataTransfer.files.length > 0) {
            event.preventDefault();
            attachments.acceptFiles(Array.from(event.dataTransfer.files));
          }
        }}
      >
        <input
          ref={attachments.inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={attachments.handleInputChange}
          accept="image/png,image/jpeg,image/webp,image/gif,text/*,.md,.json,.yaml,.yml,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.rs,.go,.java,.kt,.c,.cc,.cpp,.h,.hpp,.cs,.swift,.php,.css,.scss,.html,.htm,.vue,.svelte,.sql,.sh,.bash,.ps1,.bat,.log,.csv,.toml,.ini,.conf,.env,.xml,.graphql,.proto,.lua,.dart"
        />

        {/* 附件 chips（ZCode ChatPromptEditor topContent）：图片显示本地缩略图，
          上传中显示进度态，失败项保留在原地供移除。 */}
        {attachments.items.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {attachments.items.map((item) => (
              <div
                key={item.localId}
                title={item.error ?? item.name}
                className={cn(
                  "relative flex max-w-[240px] items-center gap-2 rounded-xl border bg-[var(--color-surface)] py-1 pl-1 pr-7",
                  item.status === "error"
                    ? "border-[var(--color-danger)]/40"
                    : "border-[var(--color-border)]",
                )}
              >
                {item.kind === "image" && item.previewUrl ? (
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    className="size-8 shrink-0 rounded-lg object-cover"
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-surface-hover)] text-[var(--color-foreground-subtle)]">
                    {item.status === "uploading" ? (
                      <LoaderCircle
                        className="size-4 animate-spin"
                        strokeWidth={1.8}
                      />
                    ) : (
                      <FileText className="size-4" strokeWidth={1.8} />
                    )}
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block truncate text-ui-sm text-[var(--color-foreground)]">
                    {item.name}
                  </span>
                  <span
                    className={cn(
                      "block truncate text-ui-xs",
                      item.status === "error"
                        ? "text-[var(--color-danger)]"
                        : "text-[var(--color-foreground-subtlest)]",
                    )}
                  >
                    {item.status === "error"
                      ? item.error
                      : item.status === "uploading"
                        ? t("chat.attachments.uploading")
                        : formatAttachmentSize(item.sizeBytes)}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={t("chat.attachments.remove")}
                  title={t("chat.attachments.remove")}
                  onClick={() => attachments.remove(item.localId)}
                  className="absolute right-1.5 top-1.5 flex size-4 items-center justify-center rounded text-[var(--color-foreground-subtle)] transition-colors hover:text-[var(--color-foreground)]"
                >
                  <X className="size-3" strokeWidth={2} />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {/* 队列编辑态横幅：此时发送不会新建 turn，而是原地替换被编辑的队列项。 */}
        {queueEditing ? (
          <div className="flex items-center gap-2 rounded-lg bg-[var(--color-surface)] px-2.5 py-1.5 text-ui-caption text-[var(--color-foreground-subtle)]">
            <Pencil className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">
              {t("chat.queue.editing")}
            </span>
            <button
              type="button"
              aria-label={t("chat.queue.editCancel")}
              title={t("chat.queue.editCancel")}
              className="shrink-0 transition-colors hover:text-[var(--color-foreground)]"
              onClick={cancelQueueEdit}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            // 手动编辑即退出回溯态：下键回空后才重新从最新一条开始。
            historyIndexRef.current = null;
            // @ / / 触发面板跟随输入实时过滤（ZCode MentionPlugin / SlashCommandPlugin）。
            assist.handleTextChange(
              event.target.value,
              event.target.selectionStart,
            );
          }}
          onPaste={(event) => {
            // 粘贴文件/图片即附件（照 ZCode prompt-input-textarea.handlePaste）：
            // 剪贴板里有 File 项时接管事件，否则保留默认的文本粘贴。
            const files: File[] = [];
            for (const item of event.clipboardData?.items ?? []) {
              if (item.kind !== "file") continue;
              const file = item.getAsFile();
              if (file) files.push(file);
            }
            if (files.length > 0) {
              event.preventDefault();
              attachments.acceptFiles(files);
            }
          }}
          onKeyDown={(event) => {
            // 建议面板打开时优先消费键盘（上下循环、Enter/Tab 确认、Esc 关闭）。
            if (assist.handleKeyDown(event)) return;
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              // 修饰键反转投递（ZCode modifiedEnterReversesDelivery 的默认开语义）。
              void submit({ startNow: event.ctrlKey || event.metaKey });
            }

            // 上/下键召回已发送输入（ZCode promptHistory）：光标在行首/行尾才接管，
            // 多行文本中的方向移动不受影响。
            if (
              !event.nativeEvent.isComposing &&
              (event.key === "ArrowUp" || event.key === "ArrowDown")
            ) {
              const el = event.currentTarget;
              const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
              const atEnd =
                el.selectionStart === el.value.length &&
                el.selectionEnd === el.value.length;
              const direction =
                event.key === "ArrowUp"
                  ? atStart
                    ? "up"
                    : null
                  : atEnd
                    ? "down"
                    : null;
              if (direction !== null) {
                const result = navigatePromptHistory(
                  historyEntries,
                  historyIndexRef.current,
                  direction,
                );
                if (result.shouldHandle) {
                  event.preventDefault();
                  historyIndexRef.current = result.nextIndex;
                  setText(result.nextValue);
                }
              }
            }
          }}
          rows={1}
          placeholder={
            sessionLoading && sessionId
              ? // 对齐 ZCode：connecting 时 placeholder 为空，由内容区展示加载状态。
                ""
              : elapsedMs !== null
                ? // 运行中显示"工作中 N"（ZCode `workingDurationLabel` 同款）。
                  t("chat.history.workingFor", {
                    duration: formatWorkDuration(elapsedMs),
                  })
                : canCompose
                  ? t(
                      resolveChatPlaceholderKey({
                        hasHistoryMessages: hasHistory,
                        isTaskProcessing: canStop,
                      }),
                    )
                  : t("chat.placeholder.noSession")
          }
          disabled={disabled}
          className={cn(
            "max-h-[268px] w-full resize-none bg-transparent px-1 py-0.5 text-ui-base leading-relaxed",
            "text-[var(--color-foreground)] placeholder:text-[var(--color-foreground-subtlest)]",
            "outline-none disabled:opacity-50",
          )}
        />

        {/* 工具栏对齐 ZCode ChatPromptEditor：leading 是「+」添加上下文与权限模式切换，
          trailing 右对齐（模型 / 发送）。 */}
        <div className="flex items-end gap-3">
          <div className="flex min-w-0 flex-1 items-center">
            <button
              type="button"
              aria-label={t("chat.composer.actionMenu")}
              aria-haspopup="menu"
              title={t("chat.composer.actionMenu")}
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={assist.openActionMenu}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] disabled:pointer-events-none disabled:opacity-50"
            >
              <Plus className="size-4" strokeWidth={1.8} />
            </button>
            <ComposerPermissionMenu />
          </div>
          <div className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
            <ComposerContextUsage />
            <ComposerThoughtLevelControl />
            <ComposerModelMenu
              open={toolbar.modelMenuOpen}
              onOpenChange={toolbar.setModelMenuOpen}
            />
            {showStop ? (
              <Button
                variant="secondary"
                size="icon"
                title={t("chat.stop")}
                aria-label={t("chat.stop")}
                className="rounded-full"
                onClick={() => void cancelRun()}
              >
                <Square className="size-4 fill-current" strokeWidth={0} />
              </Button>
            ) : (
              <Button
                variant="primary"
                size="icon"
                title={
                  queueEditing
                    ? t("chat.queue.editSubmit")
                    : routingMode === "enqueue"
                      ? t("chat.queue.enqueue")
                      : t("chat.send")
                }
                aria-label={
                  queueEditing
                    ? t("chat.queue.editSubmit")
                    : routingMode === "enqueue"
                      ? t("chat.queue.enqueue")
                      : t("chat.send")
                }
                disabled={
                  disabled ||
                  attachments.uploading ||
                  (text.trim().length === 0 && !attachments.hasAttachments)
                }
                className="rounded-full bg-[var(--color-brand)] text-ui-base text-[var(--color-foreground-inverse)] hover:bg-[var(--color-brand)]/80 hover:opacity-100"
                onClick={(event) =>
                  void submit({ startNow: event.ctrlKey || event.metaKey })
                }
              >
                <ArrowUp className="size-4" strokeWidth={2.2} />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    // ZCode ConversationComposer 外壳没有垂直 padding：dock 内输入卡下沿
    // 就是滚动视口底边，卡片与面板下沿的间距由时间线根部的 pb-4 承担。
    // 之前 dock 模式带 pb-5，卡片下方多出一条透明带，滚动时内容从那里透出。
    <div
      className={cn("w-full flex-none", className)}
      data-composer-shell=""
      aria-hidden={blockedByInteraction || undefined}
      style={blockedByInteraction ? { display: "none" } : undefined}
    >
      {/* dock 宽度与时间线共用 ZCode v4.0.0 的 `w-full max-w-6xl` 内容列；
          内层 px-2 也照 `data-v4-composer-dock-content`。草稿 hero 由 Workbench 传 max-w-2xl。 */}
      <div
        className={cn(
          "mx-auto w-full",
          contentClassName ?? CONVERSATION_CONTENT_WIDTH_CLASS_NAME,
          !draftHeader && "px-2",
        )}
      >
        {/* 原因/修复依据（ZCode `ConversationComposer.tsx:3012-3035`）：外壳常驻，
            只有 contextHeader 内容随草稿态切换。旧实现让 editor 在「有无外壳」
            两个分支间换位，React 会重挂 textarea——首发从居中草稿切到底部 dock
            时输入框丢失焦点、自动增高与内部状态全部重来，表现为卡顿。
            现在 editor 始终在同一 DOM 位置，只切外壳的 class。 */}
        <div className={cn(draftHeader && "rounded-2xl bg-[var(--color-surface)] shadow-xl/5")}>
          {draftHeader ? (
            <div className="relative z-10 flex min-w-0 flex-wrap items-center gap-0 p-1.5">
              <ComposerWorkspaceHeader />
            </div>
          ) : null}
          {editor}
        </div>
      </div>

      {/* 进入「完全访问」确认（ZCode useYoloModeConfirmation 同职责；与权限菜单共用同一 store）。 */}
      <ComposerYoloConfirmation />
    </div>
  );
}

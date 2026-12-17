import { useEffect, useRef, useState } from "react";
import { Info } from "lucide-react";
import type { PermissionOption } from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { reportApprovalCardShown } from "../store/approvalNotifications.js";
import { approvalForCard } from "../store/approvalInbox.js";
import { Button } from "./ui/button.js";
import { ComposerPermissionMenu } from "./ComposerPermissionMenu.js";
import { InteractionOriginBadge } from "./InteractionOriginBadge.js";
import { PermissionToolPreview } from "./PermissionToolPreview.js";
import { cn } from "../lib/cn.js";
import { CONVERSATION_CONTENT_WIDTH_CLASS_NAME } from "../lib/conversationLayout.js";
import { t } from "../i18n/messages.js";

/**
 * 权限审批卡。
 *
 * 结构照 ZCode `PermissionDialog.tsx`（1291 行）的可见部分逐段对齐：
 * - 卡片是中性 popover（`rounded-2xl border bg-popover shadow-xs`），不是警示黄横条；
 * - 标题「需要权限」+ 原因行 + 工具入参块，选项是**可键盘导航的 listbox**：
 *   每行 `序号 + 标签 + 说明/规则前缀`，单击未选中行只是选中、再点或确认键才提交，
 *   数字键 1-3 直接提交对应项，Enter 提交当前选中，方向键循环移动（ZCode 同模型）；
 * - 底部「键盘提示 + 确认」按钮，确认提交当前选中项。
 * 数据源是会话状态里的 `pendingInteractions`（照 ZCode），不是一次性反向 RPC。
 */
export function PermissionBar() {
  const interaction = useVelaStore(approvalForCard);
  const selectedApproval = useVelaStore((state) => state.selectedApproval);
  const pending = useVelaStore((state) => state.pendingInteractions);
  const position = interaction ? pending.indexOf(interaction) + 1 : 0;
  const queueLength = pending.length;
  const respond = useVelaStore((state) => state.respondPermission);
  const [submitting, setSubmitting] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const options = interaction?.payload.options ?? [];
  const selected = options[selectedIndex] ?? options[0];

  // 交互切换（多条审批依次处理）时回到第一项，避免上一条的选中序号泄漏。
  const interactionId = interaction?.interactionId;
  useEffect(() => {
    setSelectedIndex(0);
  }, [interactionId]);
  useEffect(() => {
    if (rootRef.current && selectedApproval && interactionId === selectedApproval.interactionId) {
      rootRef.current?.scrollIntoView({ block: "nearest" });
      rootRef.current.focus({ preventScroll: true });
      reportApprovalCardShown(selectedApproval);
    }
  }, [selectedApproval, interactionId]);

  if (!interaction) return null;
  const { payload } = interaction;

  function optionLabel(option: PermissionOption): string {
    if (option.optionId === "allowReadFile") return "本会话允许读取此文件";
    if (option.optionId === "allowReadDirectory") return "本会话允许读取此目录及其内容";
    if (option.optionId === "allow" && payload.externalRead) return "仅允许本次读取";
    if (option.optionId === "deny") return t("chat.permission.deny");
    if (option.optionId === "allowSession" && payload.toolName === "Bash") return "本会话允许这条命令";
    if (option.optionId === "allowSession")
      return t("chat.permission.allowForSession");
    return t("chat.permission.approve");
  }

  /** "允许本会话"行内展示的命令前缀（ZCode `InlinePermissionPrefixScopes`）。 */
  function optionRuleScopes(option: PermissionOption): string[] {
    if (option.optionId !== "allowSession") return [];
    const scopes: string[] = [];
    for (const update of option.permissionUpdates ?? []) {
      if (update.type !== "addRules" || update.behavior !== "allow") continue;
      for (const rule of update.rules) {
        if (rule.toolName.toLowerCase() !== "bash") continue;
        const content = rule.ruleContent?.trim();
        if (content) scopes.push(content);
      }
    }
    return scopes.slice(0, 5);
  }

  function respondWithOption(option: PermissionOption): void {
    if (!interaction || submitting) return;
    void (async () => {
      // 提交期间禁用整组交互：双击会让第二次 RPC 落到已删除的交互。
      setSubmitting(true);
      try {
        await respond({
          interactionId: interaction.interactionId,
          decision: option.optionId === "deny" ? "deny" : "allow",
          optionId: option.optionId,
          ...(option.permissionUpdates
            ? { sessionPermissionUpdates: option.permissionUpdates }
            : {}),
        });
      } finally {
        setSubmitting(false);
      }
    })();
  }

  function confirmSelection(): void {
    if (selected) respondWithOption(selected);
  }

  function moveSelection(direction: 1 | -1): void {
    if (options.length === 0) return;
    setSelectedIndex(
      (currentIndex) =>
        (currentIndex + direction + options.length) % options.length,
    );
  }

  // 键盘模型照 ZCode handleOptionKeyDown：数字键直接提交、方向键循环、Enter 确认。
  // 事件挂在整个卡片上（审批卡没有焦点陷阱）；输入类控件与菜单内不接管。
  function handleKeyDown(event: React.KeyboardEvent): void {
    if (submitting || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.repeat && (event.key === "Enter" || /^[1-9]$/.test(event.key))) {
      event.preventDefault();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, [role="menu"], [role="menuitem"]'))
      return;

    if (/^[1-9]$/.test(event.key)) {
      const option = options[Number(event.key) - 1];
      if (!option) return;
      event.preventDefault();
      setSelectedIndex(Number(event.key) - 1);
      respondWithOption(option);
      return;
    }
    switch (event.key) {
      case "ArrowUp":
      case "ArrowLeft":
        event.preventDefault();
        moveSelection(-1);
        return;
      case "ArrowDown":
      case "ArrowRight":
        event.preventDefault();
        moveSelection(1);
        return;
      case "Enter":
        event.preventDefault();
        confirmSelection();
        return;
      default:
        return;
    }
  }

  return (
    <div className="flex-none px-2 pt-2">
      <div
        className={cn("mx-auto w-full", CONVERSATION_CONTENT_WIDTH_CLASS_NAME)}
      >
        <div
          key={interaction.interactionId}
          ref={rootRef}
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          aria-busy={submitting || undefined}
          className="w-full max-h-[min(70dvh,36rem)] overflow-y-auto overscroll-contain rounded-2xl border border-input-border bg-popover shadow-[var(--shadow-composer-soft)] animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none"
        >
          <div className="flex flex-col gap-3 p-3 @md/conversation:p-4">
            <div className="space-y-3 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-ui-base font-medium leading-tight text-[var(--color-foreground-subtle)]">
                  {t("chat.permission.title")}
                </p>
                {/* 来源行：子代理派生的请求挂在父会话里展示（ZCode
                    `InteractionRequestOriginBadge` 同职责），不标来源用户不知道
                    这条请求为什么会出现。 */}
                <InteractionOriginBadge origin={interaction.origin} />
                {queueLength > 1 ? (
                  <span className="text-ui-sm text-[var(--color-foreground-subtlest)]">
                    {position} / {queueLength}
                  </span>
                ) : null}
              </div>
              <p className="text-ui-base leading-5 text-[var(--color-foreground)]">
                {payload.summary || t("chat.permission.fallbackSummary")}
              </p>
              {/* 工具入参按 toolName 分流（ZCode `PermissionDialog` 的 blockKind
                  分流同职责）：旧实现对每个工具都摊 JSON.stringify，用户审批时
                  读的是调试载荷。 */}
              <PermissionToolPreview
                toolName={payload.toolName}
                input={payload.detail}
              />
            </div>

            {/* 反馈行曾被外层 gap-3 隔开；用同一 4px 视觉分组，保留 listbox 的权限选项边界。 */}
            <div className="shrink-0 space-y-1">
              <div
                role="listbox"
                aria-label={t("chat.permission.title")}
                className="space-y-1"
              >
                {options.map((option, index) => {
                  const isSelected = index === selectedIndex;
                  const ruleScopes = optionRuleScopes(option);
                  return (
                    <button
                      key={option.optionId}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      tabIndex={isSelected ? 0 : -1}
                      disabled={submitting}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        // ZCode 同语义：未选中先选中，再点（或确认键）才提交。
                        if (isSelected) respondWithOption(option);
                        else setSelectedIndex(index);
                      }}
                      className={cn(
                        // 选项行顶对齐（ZCode 同为 items-center，但其序号
                        // self-center 只在单行时居中，长命令回行后序号会按
                        // 整行高度居中下坠——截图里「2.」掉到说明文字第二行
                        // 就是这个原因）。顶对齐让序号与标签首行对齐，
                        // 长命令再长也不下坠；单行时序号与文案同高，无变化。
                        "flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left transition-colors duration-100 disabled:opacity-60",
                        isSelected
                          ? "bg-selected text-selected-foreground"
                          : "text-foreground hover:bg-menu-hover",
                      )}
                    >
                      <span
                        className={cn(
                          "w-5 shrink-0 text-ui-base font-medium leading-5",
                          isSelected
                            ? "text-[var(--color-foreground)]"
                            : "text-[var(--color-foreground-subtlest)]",
                        )}
                      >
                        {index + 1}.
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                          <span className="inline-flex items-center gap-1 text-ui-base font-medium text-[var(--color-foreground)]">
                            {optionLabel(option)}
                          </span>
                          {option.description ? (
                            <code className="break-all text-ui-sm text-[var(--color-foreground-subtle)]">
                              {option.description}
                            </code>
                          ) : ruleScopes.length > 0 ? (
                            <span className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
                              {ruleScopes.map((scope, scopeIndex) => (
                                <code
                                  key={`${scope}:${scopeIndex}`}
                                  className="min-w-0 whitespace-pre-wrap break-all font-mono text-ui-base leading-5 text-[var(--color-foreground-subtle)]"
                                >
                                  {scope}
                                </code>
                              ))}
                            </span>
                          ) : option.optionId === "allowSession" ? (
                            <span className="text-ui-base leading-4 text-[var(--color-foreground-subtle)]">
                              {t("chat.permission.allowForSession.description")}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-1 pt-3">
              <p className="flex items-center gap-2 text-ui-base text-[var(--color-foreground-subtle)]">
                {/* 弹窗内切换权限模式（ZCode modeSwitch 同职责）：模式是会话状态，
                    切换立即经 patch 生效，broker 每次裁决都读库里当前值。 */}
                <ComposerPermissionMenu />
                <span className="inline-flex items-center gap-2">
                  <Info
                    className="size-4 shrink-0 text-[var(--color-foreground)]"
                    aria-hidden="true"
                  />
                  {t("chat.permission.keyboardHint")}
                </span>
              </p>
              <Button
                type="button"
                size="md"
                aria-label={t("common.confirm")}
                disabled={submitting || !selected}
                variant="primary"
                onClick={confirmSelection}
              >
                {t("common.confirm")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

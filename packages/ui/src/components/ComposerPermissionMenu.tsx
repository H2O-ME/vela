import { memo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Hand,
  ShieldAlert,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import type { SessionPermissionMode } from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { requestPermissionModeChange, permissionScopeKey } from "../store/yoloConfirmation.js";
import { cn } from "../lib/cn.js";
import { t, type MessageId } from "../i18n/messages.js";
import { MenuPopover } from "./ui/menu-popover.js";
import { ExternalReadGrants } from "./ExternalReadGrants.js";

/**
 * composer 左下角的权限模式菜单。
 *
 * 逐条对齐 ZCode `V4ComposerModeSwitch`（`v4/composer/V4ComposerModeControls.tsx`）：
 * - 触发器是 ghost 按钮：图标 + 当前模式名 + chevron，高 28px；
 * - 菜单向上展开，w-64，单选；每项 `min-h-13`、图标 + 名称 + 描述，选中项右侧打勾；
 * - 自主模式（guarded）用 icon-blue，完全访问（yolo）用 warning 着色。
 *
 * ZCode 的模式目录还有 `plan`（拆成独立勾选项）与历史档 `default` / `edit`；
 * Vela 没有计划模式，也不保留历史值，只暴露真正能改变裁决的三档。
 */
const MODE_OPTIONS: readonly {
  id: SessionPermissionMode;
  label: MessageId;
  description: MessageId;
  icon: LucideIcon;
}[] = [
  {
    id: "build",
    label: "mode.label.glm.build",
    description: "mode.description.glm.build",
    icon: Hand,
  },
  {
    id: "guarded",
    label: "mode.label.glm.guarded",
    description: "mode.description.glm.guarded",
    icon: ShieldCheck,
  },
  {
    id: "yolo",
    label: "mode.label.glm.yolo",
    description: "mode.description.glm.yolo",
    icon: ShieldAlert,
  },
];

/** 照 ZCode `modeTriggerColor`：高权限模式必须有持续可见的颜色提示。 */
function triggerTone(mode: SessionPermissionMode): string {
  if (mode === "guarded") {
    return "text-[var(--color-icon-blue)] hover:text-[var(--color-icon-blue)]";
  }
  if (mode === "yolo") return "text-[var(--color-warning)] hover:text-[var(--color-warning)]";
  return "text-[var(--color-foreground-subtle)] hover:text-[var(--color-foreground)]";
}

export const ComposerPermissionMenu = memo(function ComposerPermissionMenu() {
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const sessionMode = useVelaStore(
    (state) => state.sessions.find((entry) => entry.id === state.activeSessionId)?.permissionMode,
  );
  const draftMode = useVelaStore((state) => state.draftPermissionMode);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const setSessionPermissionMode = useVelaStore((state) => state.patchActiveSession);
  const setDraftPermissionMode = useVelaStore((state) => state.setDraftPermissionMode);

  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // 草稿页还没有会话：模式先记在 store 里，首发建会话后由 patch 落库。
  const mode = sessionMode ?? draftMode ?? "build";
  const selected = MODE_OPTIONS.find((option) => option.id === mode) ?? MODE_OPTIONS[0]!;
  const SelectedIcon = selected.icon;
  const disabled = !sessionId && !activeProjectId;

  return (
    <div className="relative flex min-w-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("chat.toolbar.mode.label")}
        title={t(selected.label)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex h-7 min-w-0 items-center gap-1 rounded-lg px-2 text-ui-caption transition-colors hover:bg-hover aria-expanded:bg-selected disabled:pointer-events-none disabled:opacity-50",
          triggerTone(mode),
        )}
      >
        <SelectedIcon className="size-4 shrink-0" strokeWidth={1.8} />
        <span className="truncate text-foreground-subtle @max-[26rem]/editor:sr-only">{t(selected.label)}</span>
        <ChevronDown className="size-3.5 shrink-0 text-foreground-subtle" strokeWidth={1.8} />
      </button>

      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align="start"
        className="w-64"
      >
        {MODE_OPTIONS.map((option) => {
          const Icon = option.icon;
          const active = option.id === mode;
          return (
            <button
              key={option.id}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              onClick={() => {
                setOpen(false);
                if (active) return;
                // 与快捷键同一入口（ZCode `requestSwitchMode` → useYoloModeConfirmation）：
                // 菜单点选「完全访问」同样必须过风险确认。
                requestPermissionModeChange(
                  option.id,
                  mode,
                  permissionScopeKey(sessionId, activeProjectId),
                  () => {
                    if (sessionId) void setSessionPermissionMode({ permissionMode: option.id });
                    else setDraftPermissionMode(option.id);
                  },
                );
              }}
              className={cn(
                "relative flex min-h-13 w-full items-start gap-2.5 rounded-md py-2 pl-2 pr-8 text-left text-ui-base transition-colors duration-100",
                active ? "bg-selected text-selected-foreground" : "text-foreground hover:bg-menu-hover",
              )}
            >
              <Icon className="mt-0.5 size-4.5 shrink-0" strokeWidth={1.8} />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span>{t(option.label)}</span>
                <span className="text-ui-sm text-[var(--color-foreground-subtle)]">
                  {t(option.description)}
                </span>
              </span>
              {active ? (
                <Check
                  className="absolute right-2 top-1/2 size-4 -translate-y-1/2 text-[var(--color-foreground-subtle)]"
                  strokeWidth={2}
                />
              ) : null}
            </button>
          );
        })}
        {open && sessionId ? <ExternalReadGrants key={sessionId} sessionId={sessionId} /> : null}
      </MenuPopover>
    </div>
  );
});

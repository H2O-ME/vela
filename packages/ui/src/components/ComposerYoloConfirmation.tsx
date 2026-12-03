import { useEffect, useState } from "react";
import { Folder, Globe, SquareTerminal, TriangleAlert } from "lucide-react";
import { t, type MessageId } from "../i18n/messages.js";
import { cn } from "../lib/cn.js";
import { useVelaStore } from "../store/StoreProvider.js";
import {
  permissionScopeKey,
  useYoloConfirmationStore,
} from "../store/yoloConfirmation.js";
import { Button } from "./ui/button.js";
import { DialogShell } from "./ui/prompt-dialog.js";

/**
 * 进入「完全访问」的确认框（照 ZCode `ConfirmDialog.tsx` 的
 * `isYoloConfirmation` 分支逐段移植）。
 *
 * ZCode 把这类确认放在全局确认框里，`useYoloModeConfirmation` 在
 * `V4ComposerModeControls`（菜单 + 快捷键循环）中统一包装；Vela 用
 * `store/yoloConfirmation.ts` 收口同一职责，这里只做展示：
 * 风险分类清单 + 必须勾选「我已了解风险」才能确认 + 取消键默认聚焦。
 *
 * 为什么必须勾选：进入 yolo 后文件写入、终端命令、网络访问都不再逐次确认；
 * ZCode 用 `requiredAcknowledgement` 语义挡住"连按 Enter 误确认"。Vela 同样
 * 只在勾选后启用确认键，Enter 不做全局兜底（`destructive` 弹窗不接 Enter）。
 */
const CATEGORIES: readonly {
  id: string;
  labelId: MessageId;
  descriptionId: MessageId;
  icon: typeof Folder;
  tone: string;
}[] = [
  {
    id: "files",
    labelId: "mode.yoloConfirmation.files",
    descriptionId: "mode.yoloConfirmation.files.description",
    icon: Folder,
    tone: "text-[var(--color-icon-blue)]",
  },
  {
    id: "commands",
    labelId: "mode.yoloConfirmation.commands",
    descriptionId: "mode.yoloConfirmation.commands.description",
    icon: SquareTerminal,
    tone: "text-[var(--color-foreground-subtle)]",
  },
  {
    id: "network",
    labelId: "mode.yoloConfirmation.network",
    descriptionId: "mode.yoloConfirmation.network.description",
    icon: Globe,
    tone: "text-[var(--color-icon-blue)]",
  },
];

export function ComposerYoloConfirmation() {
  const pending = useYoloConfirmationStore((state) => state.pending);
  const settle = useYoloConfirmationStore((state) => state.settle);
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const [acknowledged, setAcknowledged] = useState(false);

  const currentScope = permissionScopeKey(activeSessionId, activeProjectId);

  // 勾选只属于本次请求：关闭后再次打开不能沿用上次的风险确认。
  useEffect(() => {
    if (!pending) setAcknowledged(false);
  }, [pending]);

  // 目标切换即作废待确认请求（ZCode `useYoloModeConfirmation` 在 scope 变化时
  // abort）：否则在 A 会话弹的框确认下去，会把 B 会话切成完全访问。
  useEffect(() => {
    if (pending && pending.scopeKey !== currentScope) settle(false);
  }, [currentScope, pending, settle]);

  return (
    <DialogShell
      open={pending !== null}
      onCancel={() => settle(false)}
      labelledBy="mode.yoloConfirmation.title"
      className="max-h-[calc(100dvh-2rem)] max-w-md overflow-y-auto p-4 sm:p-5"
    >
      <h2
        id="mode.yoloConfirmation.title"
        className="flex items-center gap-3 text-ui-base font-semibold text-[var(--color-foreground)]"
      >
        <TriangleAlert
          className="size-5 shrink-0 text-[var(--color-warning)]"
          aria-hidden="true"
        />
        {t("mode.yoloConfirmation.title")}
      </h2>
      <p className="mt-2 text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)] sm:leading-6">
        {t("mode.yoloConfirmation.description")}
      </p>

      <ul className="mt-3 divide-y divide-[var(--color-border)] rounded-xl bg-[var(--color-surface)] px-3">
        {CATEGORIES.map((category) => {
          const Icon = category.icon;
          return (
            <li key={category.id} className="flex items-center gap-3 py-2">
              <Icon
                className={cn("size-5 shrink-0", category.tone)}
                aria-hidden="true"
              />
              <div className="min-w-0 space-y-0.5">
                <p className="text-ui-base font-semibold text-[var(--color-foreground)]">
                  {t(category.labelId)}
                </p>
                <p className="text-ui-sm text-[var(--color-foreground-subtle)]">
                  {t(category.descriptionId)}
                </p>
              </div>
            </li>
          );
        })}
      </ul>

      <p className="mt-3 text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)]">
        {t("mode.yoloConfirmation.risk")}
      </p>

      <label className="mt-3 flex cursor-pointer items-start gap-2 text-ui-base leading-relaxed text-[var(--color-foreground)]">
        <input
          type="checkbox"
          className="mt-1"
          checked={acknowledged}
          onChange={(event) => setAcknowledged(event.target.checked)}
        />
        <span>{t("mode.yoloConfirmation.acknowledgement")}</span>
      </label>

      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={() => settle(false)}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="danger"
          size="sm"
          disabled={!acknowledged}
          onClick={() => settle(true)}
        >
          {t("mode.yoloConfirmation.confirm")}
        </Button>
      </div>
    </DialogShell>
  );
}

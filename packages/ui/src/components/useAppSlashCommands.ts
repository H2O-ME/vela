import { useMemo } from "react";
import { useVelaStore } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import type { AppSlashCommand } from "../lib/composerSlashCommands.js";

/**
 * composer 的 `/` 面板命令集（ZCode `AppSlashCommand` 同构）。
 *
 * 只挂 Vela 真实存在的动作：ZCode 的 `/reload`（重启任务）与 `/side`
 * （辅助对话）没有对应能力，`/plan` 依赖计划模式（Vela 只有权限档位），
 * 均不放入面板。
 */
export function useAppSlashCommands(options: {
  onOpenSettings?: (() => void) | undefined;
}): AppSlashCommand[] {
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const startNewTask = useVelaStore((state) => state.startNewTask);
  const compactSession = useVelaStore((state) => state.compactSession);
  const onOpenSettings = options.onOpenSettings;

  return useMemo<AppSlashCommand[]>(() => {
    const commands: AppSlashCommand[] = [
      {
        value: "new",
        label: t("chat.slash.app.new.label"),
        description: t("chat.slash.app.new.description"),
        keywords: ["new", "task", "新建", "任务", "新会话"],
        run: () => {
          void startNewTask();
        },
      },
    ];
    if (onOpenSettings) {
      commands.push({
        value: "settings",
        label: t("chat.slash.app.settings.label"),
        description: t("chat.slash.app.settings.description"),
        keywords: ["settings", "preferences", "设置", "偏好"],
        run: () => onOpenSettings(),
      });
    }
    if (sessionId) {
      commands.push({
        value: "compact",
        label: t("chat.slash.app.compact.label"),
        description: t("chat.slash.app.compact.description"),
        keywords: ["compact", "compress", "压缩", "上下文"],
        run: async () => {
          await compactSession();
          return true;
        },
      });
    }
    return commands;
  }, [compactSession, onOpenSettings, sessionId, startNewTask]);
}

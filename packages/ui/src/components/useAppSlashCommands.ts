import { useMemo } from "react";
import { useVelaStore } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import {
  splitFirstToken,
  type AppSlashCommand,
} from "../lib/composerSlashCommands.js";

/**
 * composer 的 `/` 面板命令集（ZCode `AppSlashCommand` 同构）。
 *
 * 只挂 Vela 真实存在的动作：ZCode 的 `/reload`（重启任务）与 `/side`
 * （辅助对话）没有对应能力，`/plan` 依赖计划模式（Vela 只有权限档位），
 * 均不放入面板。从 Composer 拆出是因为命令表随 `/expert` 子命令增长，
 * 放在组件里会超出单文件行数上限。
 */
export function useAppSlashCommands(options: {
  onOpenSettings?: (() => void) | undefined;
}): AppSlashCommand[] {
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const startNewTask = useVelaStore((state) => state.startNewTask);
  const compactSession = useVelaStore((state) => state.compactSession);
  const startExpertWorkflow = useVelaStore(
    (state) => state.startExpertWorkflow,
  );
  const refreshWorkflowStatus = useVelaStore(
    (state) => state.refreshWorkflowStatus,
  );
  const cancelWorkflow = useVelaStore((state) => state.cancelWorkflow);
  const resumeWorkflow = useVelaStore((state) => state.resumeWorkflow);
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
      // 照 ZCode `command-center/handlers/expert.ts`：无参数 = status；
      // status/resume/stop|cancel 带可选 runId；其余文本整段作为任务启动。
      // Vela 的工作流必须挂在父会话上（cwd 取项目根），所以没有会话时不提供。
      commands.push({
        value: "expert",
        label: t("chat.slash.app.expert.label"),
        description: t("chat.slash.app.expert.description"),
        keywords: ["expert", "workflow", "专家", "工作流"],
        takesArguments: true,
        run: async (args) => {
          const trimmed = args.trim();
          if (trimmed.length === 0) {
            await refreshWorkflowStatus();
            return true;
          }
          const { head, rest } = splitFirstToken(trimmed);
          const action = head.toLowerCase();
          if (action === "status") {
            await refreshWorkflowStatus(rest || undefined);
            return true;
          }
          if (action === "resume") {
            await resumeWorkflow(rest || undefined);
            return true;
          }
          if (action === "stop" || action === "cancel") {
            await cancelWorkflow(rest || undefined);
            return true;
          }
          return await startExpertWorkflow(trimmed);
        },
      });
    }
    return commands;
  }, [
    cancelWorkflow,
    compactSession,
    onOpenSettings,
    refreshWorkflowStatus,
    resumeWorkflow,
    sessionId,
    startExpertWorkflow,
    startNewTask,
  ]);
}

import { ShieldAlert } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { t } from "../i18n/messages.js";

/**
 * 权限审批条。
 *
 * 数据来源是会话状态里的 `pendingInteractions`（照 ZCode），不是一次性
 * 反向 RPC 请求——重连或 resync 之后审批条依然在。
 *
 * 常驻在输入区上方而不是弹模态框：模态框会阻断用户阅读 Agent 正在做什么，
 * 而审批的关键恰恰是"看着上下文做决定"。
 */
export function PermissionBar() {
  const interaction = useVelaStore((state) => state.pendingInteractions[0] ?? null);
  const respond = useVelaStore((state) => state.respondPermission);

  if (!interaction) return null;

  const { payload } = interaction;

  return (
    <div className="flex-none px-6 pt-2">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 rounded-xl border border-[var(--color-warning)]/35 bg-[var(--color-warning-surface)] px-3 py-2.5">
        <div className="flex items-start gap-2">
          <ShieldAlert
            className="mt-0.5 size-4 flex-none text-[var(--color-warning)]"
            strokeWidth={1.9}
          />
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-ui-base font-medium text-[var(--color-foreground)]">
              {t("chat.permission.required", { toolName: payload.toolName })}
            </p>
            <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)]">
              {payload.summary || t("chat.permission.fallbackSummary")}
            </p>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--color-surface)] px-2 py-1.5 font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-subtle)]">
              {JSON.stringify(payload.detail, null, 2)}
            </pre>
          </div>
        </div>

        <div className="flex items-center justify-end gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void respond({ interactionId: interaction.interactionId, decision: "deny" })}
          >
            {t("chat.permission.deny")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              void respond({
                interactionId: interaction.interactionId,
                decision: "allow",
                // 照 ZCode：会话授权不是新的裁决值，而是 allow + 会话级规则更新。
                sessionPermissionUpdates: [
                  {
                    type: "addRules",
                    behavior: "allow",
                    rules: [{ toolName: payload.toolName }],
                  },
                ],
              })
            }
          >
            {t("chat.permission.allowForSession")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void respond({ interactionId: interaction.interactionId, decision: "allow" })}
          >
            {t("chat.permission.approve")}
          </Button>
        </div>
      </div>
    </div>
  );
}

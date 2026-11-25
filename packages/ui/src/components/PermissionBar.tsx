import { ShieldAlert } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";

/**
 * 权限审批条。
 *
 * 常驻在输入区上方而不是弹模态框：模态框会阻断用户阅读 Agent 正在做什么，
 * 而审批的关键恰恰是"看着上下文做决定"。这条也刻意不做"记住选择"的默认勾选，
 * 会话级记住必须由用户主动点击。
 */
export function PermissionBar() {
  const request = useVelaStore((state) => state.pendingPermission);
  const respond = useVelaStore((state) => state.respondPermission);

  if (!request) return null;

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
              Permission required: {request.toolName}
            </p>
            <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-muted)]">
              {request.reason || "This tool can modify your workspace or run commands."}
            </p>
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--color-surface)] px-2 py-1.5 font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-muted)]">
              {JSON.stringify(request.input, null, 2)}
            </pre>
          </div>
        </div>

        <div className="flex items-center justify-end gap-1.5">
          <Button variant="ghost" size="sm" onClick={() => void respond("deny")}>
            Deny
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void respond("allow_session")}>
            Allow for session
          </Button>
          <Button variant="primary" size="sm" onClick={() => void respond("allow")}>
            Allow once
          </Button>
        </div>
      </div>
    </div>
  );
}

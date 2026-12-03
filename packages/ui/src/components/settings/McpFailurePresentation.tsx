import { useRef, useState } from "react";
import { Info } from "lucide-react";
import type { McpServerFailureKind } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t, type MessageId } from "../../i18n/messages.js";
import { MenuPopover } from "../ui/menu-popover.js";

/**
 * MCP 失败呈现（照 ZCode `settings/McpFailurePresentation.tsx`）。
 *
 * 结构：摘要文案（按 failureKind 分类）+ Info 按钮 → Popover 里两段：
 * **处理建议**（`failureAdvice.*`）与**错误详情**（原始 error，等宽可选中）。
 *
 * 为什么必须有技术详情出口：分类文案只回答"哪一类失败"，排查真正需要的
 * stderr / 协议错误只在 `status.error` 里。ZCode 把它放在同一行的 popover，
 * 旧实现注释写着"保留供展开查看"但根本没有展开 UI，信息等于丢了。
 *
 * 偏离：Vela 没有 Radix Popover，用仓内 `MenuPopover`（同一套定位与关闭
 * 协议，见 ui/menu-popover.tsx）。
 */

/** 照 ZCode `resolveMcpFailureMessageId`：缺省回退 `connectionFailed`。 */
function failureMessageId(kind: McpServerFailureKind | undefined): MessageId {
  switch (kind) {
    case "spawn_failed":
      return "mcpSettings.failure.spawnFailed";
    case "connect_timeout":
      return "mcpSettings.failure.connectTimeout";
    case "tool_list_failed":
      return "mcpSettings.failure.toolListFailed";
    case "unexpected_disconnect":
      return "mcpSettings.failure.unexpectedDisconnect";
    default:
      return "mcpSettings.failure.connectionFailed";
  }
}

function failureAdviceId(kind: McpServerFailureKind | undefined): MessageId {
  switch (kind) {
    case "spawn_failed":
      return "mcpSettings.failureAdvice.spawnFailed";
    case "connect_timeout":
      return "mcpSettings.failureAdvice.connectTimeout";
    case "tool_list_failed":
      return "mcpSettings.failureAdvice.toolListFailed";
    case "unexpected_disconnect":
      return "mcpSettings.failureAdvice.unexpectedDisconnect";
    default:
      return "mcpSettings.failureAdvice.connectionFailed";
  }
}

export function McpFailurePresentation({
  error,
  failureKind,
}: {
  error?: string;
  failureKind?: McpServerFailureKind;
}) {
  // 每个实例持有自己的锚点与开合状态：ZCode 的 Popover 也是逐行独立、
  // 非受控的。共享 ref 会让多行时浮层锚到最后渲染的那一行。
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const toggleDetails = (): void => setDetailsOpen((open) => !open);

  return (
    <>
      <div className="mt-1 flex min-w-0 items-center gap-1 text-ui-base text-[var(--color-foreground-subtle)]">
        <span className="min-w-0">{t(failureMessageId(failureKind))}</span>
        <button
          ref={anchorRef}
          type="button"
          aria-label={t("mcpSettings.failure.technicalDetails")}
          title={t("mcpSettings.failure.technicalDetails")}
          aria-expanded={detailsOpen}
          // 行本身可能可点（展开编辑），Info 不能冒泡触发行级动作。
          onClick={(event) => {
            event.stopPropagation();
            toggleDetails();
          }}
          className="-my-1 flex size-5 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtlest)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground-subtle)]"
        >
          <Info className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <MenuPopover
        open={detailsOpen}
        onClose={() => setDetailsOpen(false)}
        anchorRef={anchorRef}
        align="start"
        side="top"
        className={cn(
          "max-h-[calc(100dvh-2rem)] w-80 max-w-[calc(100vw-1rem)] space-y-2 overflow-y-auto p-3",
        )}
      >
        <div className="text-ui-sm font-medium text-[var(--color-foreground)]">
          {t("mcpSettings.failure.adviceTitle")}
        </div>
        <p className="select-text text-ui-sm text-[var(--color-foreground-subtle)]">
          {t(failureAdviceId(failureKind))}
        </p>
        {error ? (
          <>
            <div className="text-ui-sm font-medium text-[var(--color-foreground)]">
              {t("mcpSettings.failure.errorDetails")}
            </div>
            <div className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-ui-xs text-[var(--color-foreground-subtle)] select-text">
              {error}
            </div>
          </>
        ) : null}
      </MenuPopover>
    </>
  );
}

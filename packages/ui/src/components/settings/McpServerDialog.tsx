import { useRef, type ReactNode } from "react";
import { useOverlayFocus } from "../../lib/useOverlayFocus.js";
import { settingsInputClass } from "./SettingsControls.js";
import type { McpServerTransportType } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import type { ServerDraft } from "./mcpForm.js";

/**
 * MCP 服务器编辑对话框（从 McpSettingsSection 拆出 —— 单文件超出架构 600 行上限）。
 *
 * 纯渲染装配：字段控件与保存/取消回调由 Section 持有；本文件只负责
 * 对话框结构、stdio/http 两支字段与搜索定位高亮（mcp-env/mcp-headers）。
 */
export function McpServerDialog({
  draft,
  saving,
  errorMessage,
  highlightedSettingId,
  onChange,
  onCancel,
  onSave,
}: {
  draft: ServerDraft;
  saving: boolean;
  errorMessage: string | null;
  /** 搜索定位目标字段 id（env/headers 在对话框内，打开后继续滚到字段）。 */
  highlightedSettingId?: string | null;
  onChange(next: ServerDraft): void;
  onCancel(): void;
  onSave(): void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useOverlayFocus(panelRef, true);
  const inputClass = settingsInputClass;
  const textareaClass = cn(settingsInputClass, "h-auto min-h-20 resize-y py-2 font-mono text-ui-caption leading-relaxed");

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--color-overlay)] p-4 animate-in fade-in-0 duration-100"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onCancel();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcp-server-dialog-title"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.stopPropagation();
          if (!saving && !event.repeat) onCancel();
        }}
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-[var(--shadow-menu)] outline-none animate-in fade-in-0 zoom-in-95 duration-150"
      >
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <h2
            id="mcp-server-dialog-title"
            className="text-ui-base font-semibold text-[var(--color-foreground)]"
          >
            {draft.originalName ? t("mcpSettings.edit") : t("mcpSettings.add")}
          </h2>

          <div className="mt-3 flex flex-col gap-3">
            <Field label={t("mcpSettings.name")}>
              <input
                className={inputClass}
                value={draft.name}
                onChange={(event) =>
                  onChange({ ...draft, name: event.target.value })
                }
              />
            </Field>
            <Field label={t("mcpSettings.type")}>
              <select
                className={inputClass}
                value={draft.type}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    type: event.target.value as McpServerTransportType,
                  })
                }
              >
                <option value="stdio">stdio</option>
                <option value="http">http</option>
                <option value="sse">sse</option>
              </select>
            </Field>
            {draft.type === "stdio" ? (
              <>
                <Field label={t("mcpSettings.command")}>
                  <input
                    className={inputClass}
                    value={draft.command}
                    onChange={(event) =>
                      onChange({ ...draft, command: event.target.value })
                    }
                  />
                </Field>
                <Field label={t("mcpSettings.args")}>
                  <textarea
                    className={textareaClass}
                    value={draft.argsText}
                    onChange={(event) =>
                      onChange({ ...draft, argsText: event.target.value })
                    }
                  />
                </Field>
                <Field label={t("mcpSettings.cwd")}>
                  <input
                    className={inputClass}
                    value={draft.cwd}
                    onChange={(event) =>
                      onChange({ ...draft, cwd: event.target.value })
                    }
                  />
                </Field>
                <Field
                  label={t("mcpSettings.env")}
                  settingId="mcp-env"
                  searchHighlighted={highlightedSettingId === "mcp-env"}
                >
                  <textarea
                    className={textareaClass}
                    value={draft.envText}
                    onChange={(event) =>
                      onChange({ ...draft, envText: event.target.value })
                    }
                  />
                </Field>
              </>
            ) : (
              <>
                <Field label={t("mcpSettings.url")}>
                  <input
                    className={inputClass}
                    value={draft.url}
                    onChange={(event) =>
                      onChange({ ...draft, url: event.target.value })
                    }
                  />
                </Field>
                <Field
                  label={t("mcpSettings.headers")}
                  settingId="mcp-headers"
                  searchHighlighted={highlightedSettingId === "mcp-headers"}
                >
                  <textarea
                    className={textareaClass}
                    value={draft.headersText}
                    onChange={(event) =>
                      onChange({ ...draft, headersText: event.target.value })
                    }
                  />
                </Field>
              </>
            )}
            <Field label={t("mcpSettings.form.timeoutMs")}>
              <input
                className={inputClass}
                type="number"
                min={1}
                inputMode="numeric"
                placeholder="30000"
                value={draft.timeoutMsText}
                onChange={(event) =>
                  onChange({ ...draft, timeoutMsText: event.target.value })
                }
              />
            </Field>
            <label className="flex items-center gap-2 text-ui-base text-[var(--color-foreground)]">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) =>
                  onChange({ ...draft, enabled: event.target.checked })
                }
              />
              {t("mcpSettings.enabled")}
            </label>
          </div>

          {errorMessage ? (
            <p className="mt-3 text-ui-sm text-[var(--color-danger)]">
              {errorMessage}
            </p>
          ) : null}
        </div>

        <div className="flex flex-none justify-end gap-2 border-t border-[var(--color-border)] p-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={saving}
            onClick={onCancel}
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={saving}
            onClick={onSave}
          >
            {saving ? t("mcpSettings.saving") : t("mcpSettings.save")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  settingId,
  searchHighlighted = false,
  children,
}: {
  label: string;
  /** 搜索定位目标 id（env/headers 字段）。 */
  settingId?: string;
  searchHighlighted?: boolean;
  children: ReactNode;
}) {
  return (
    <label
      data-settings-row={settingId}
      className={cn(
        "flex flex-col gap-1 rounded-md",
        searchHighlighted && "task-search-result-highlight",
      )}
    >
      <span className="text-ui-sm text-[var(--color-foreground-subtle)]">
        {label}
      </span>
      {children}
    </label>
  );
}

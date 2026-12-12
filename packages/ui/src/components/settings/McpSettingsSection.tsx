import { useEffect, useState, type ReactNode } from "react";
import {
  ChevronRight,
  LoaderCircle,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from "lucide-react";
import type {
  McpServerConfig,
  McpServerTransportType,
  McpSnapshot,
} from "@vela/shared";
import { checkEndpointUrl } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { useVelaServices } from "../../store/StoreProvider.js";
import { toast } from "../ui/toast.js";
import { Button } from "../ui/button.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import { McpFailurePresentation } from "./McpFailurePresentation.js";
import {
  buildConfig,
  draftFromServer,
  emptyDraft,
  type ServerDraft,
} from "./mcpForm.js";

/**
 * MCP 设置分区。
 *
 * 列表 + 单服务器表单：stdio（command/args/cwd/env）与 http/sse（url/headers）。
 * env 与 headers 用 JSON 对象编辑——与 mcp.json 的落盘形态一致，用户可以直接
 * 从别处拷贝；ZCode 用逐行 key/value 编辑器，Vela 首版不做这一层表单化。
 *
 * 保存后 Host 立即重连（`IMcpService.save`），状态列直接反映结果；
 * 失败信息原样展示，不把 stderr 藏进日志。
 */

/**
 * 状态行文案。失败态由 `McpFailurePresentation` 单独渲染（摘要 + Info），
 * 这里只保留非失败态与「失败但无 error 也没分类」的兜底。
 */
function statusLabel(servers: McpSnapshot["servers"], name: string): string {
  const status = servers.find((server) => server.name === name)?.status;
  if (!status) return "";
  switch (status.kind) {
    case "connected":
      return t("mcpSettings.status.connected", { count: status.toolCount });
    case "connecting":
      return t("mcpSettings.status.connecting");
    case "disabled":
      return t("mcpSettings.status.disabled");
    case "failed":
      return status.error
        ? `${t("mcpSettings.status.failed")}: ${status.error}`
        : t("mcpSettings.status.failed");
    default:
      return t("mcpSettings.status.disconnected");
  }
}

export function McpSettingsSection({
  highlightedSettingId,
}: {
  /** 搜索定位目标行 id（宿主 searchTarget 派生）：mcp-add 落到添加按钮，mcp-env/mcp-headers 落到对话框字段。 */
  highlightedSettingId?: string | null;
} = {}) {
  const services = useVelaServices();
  const [snapshot, setSnapshot] = useState<McpSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ServerDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);

  async function probe(): Promise<void> {
    setProbing(true);
    setSaveError(null);
    try {
      // 显式探活而非只读 list：HTTP/SSE 无声死亡时只有 ping 能暴露。
      setSnapshot(await services.mcpService.probe());
    } catch {
      setSaveError(t("mcpSettings.probeFailed"));
    } finally {
      setProbing(false);
    }
  }

  async function refresh(): Promise<void> {
    setLoading(true);
    try {
      setSnapshot(await services.mcpService.list());
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function persist(
    servers: Record<string, McpServerConfig>,
  ): Promise<void> {
    setSaving(true);
    setSaveError(null);
    try {
      setSnapshot(await services.mcpService.save({ servers }));
      // 保存反馈（照 ZCode SavedHint）：改完无提示用户会怀疑没存上。
      toast(t("settings.savedHint"), { variant: "success" });
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function submitDraft(): Promise<void> {
    if (!draft || !snapshot) return;
    setFormError(null);
    const name = draft.name.trim();
    if (name.length === 0) {
      setFormError(t("mcpSettings.nameRequired"));
      return;
    }
    if (draft.type === "stdio" && draft.command.trim().length === 0) {
      setFormError(t("mcpSettings.commandRequired"));
      return;
    }
    if (draft.type !== "stdio" && draft.url.trim().length === 0) {
      setFormError(t("mcpSettings.urlRequired"));
      return;
    }
    if (draft.type !== "stdio") {
      // 与服务端同一套 endpoint 校验（`checkEndpointUrl`）：只允许 http(s)、
      // 不得内嵌凭据。环回与私网放行——本地 MCP 服务器是一等场景。
      const checked = checkEndpointUrl(draft.url);
      if (!checked.ok) {
        setFormError(
          checked.error === "unsupported_protocol"
            ? t("mcpSettings.urlInvalidProtocol")
            : checked.error === "credentials"
              ? t("mcpSettings.urlHasCredentials")
              : t("mcpSettings.urlMalformed"),
        );
        return;
      }
    }
    if (
      name !== draft.originalName &&
      snapshot.servers.some((server) => server.name === name)
    ) {
      setFormError(t("mcpSettings.duplicateName"));
      return;
    }

    let config: McpServerConfig;
    try {
      config = buildConfig(draft);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
      return;
    }

    const servers: Record<string, McpServerConfig> = {};
    for (const server of snapshot.servers) {
      if (server.name === draft.originalName) continue;
      servers[server.name] = server.config;
    }
    servers[name] = config;
    await persist(servers);
    setDraft(null);
  }

  async function toggleServer(name: string, enabled: boolean): Promise<void> {
    if (!snapshot) return;
    const servers: Record<string, McpServerConfig> = {};
    for (const server of snapshot.servers) {
      servers[server.name] =
        server.name === name ? { ...server.config, enabled } : server.config;
    }
    await persist(servers);
  }

  async function confirmDelete(): Promise<void> {
    if (!snapshot || deleteTarget === null) return;
    const servers: Record<string, McpServerConfig> = {};
    for (const server of snapshot.servers) {
      if (server.name === deleteTarget) continue;
      servers[server.name] = server.config;
    }
    setDeleteTarget(null);
    await persist(servers);
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-ui-lg font-semibold text-[var(--color-foreground)]">
            {t("settings.mcpTitle")}
          </h2>
          <p className="mt-0.5 text-ui-sm text-[var(--color-foreground-subtle)]">
            {t("mcpSettings.emptyHint")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={probing || saving}
            title={t("mcpSettings.probe")}
            onClick={() => void probe()}
          >
            {probing ? (
              <LoaderCircle className="size-3.5 animate-spin" strokeWidth={2} />
            ) : (
              <RefreshCw className="size-3.5" strokeWidth={2} />
            )}
            {t("mcpSettings.probe")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            data-settings-row="mcp-add"
            className={highlightedSettingId === "mcp-add" ? "task-search-result-highlight" : undefined}
            disabled={saving || !snapshot || !!snapshot.error}
            onClick={() => {
              setFormError(null);
              setDraft(emptyDraft());
            }}
          >
            <Plus className="size-3.5" strokeWidth={2} />
            {t("mcpSettings.add")}
          </Button>
        </div>
      </div>

      {snapshot?.error ? (
        <div className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger-surface)] px-3 py-2 text-ui-sm text-[var(--color-danger)]">
          {t("mcpSettings.configError", { error: snapshot.error })}
        </div>
      ) : null}
      {saveError ? (
        <div className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger-surface)] px-3 py-2 text-ui-sm text-[var(--color-danger)]">
          {saveError}
        </div>
      ) : null}

      {loading && snapshot === null ? (
        <div className="px-1 py-6 text-ui-base text-[var(--color-foreground-subtle)]">
          {t("common.loading")}
        </div>
      ) : snapshot && snapshot.servers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--color-border)] px-3 py-8 text-center text-ui-base text-[var(--color-foreground-subtlest)]">
          {t("mcpSettings.empty")}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {snapshot?.servers.map((server) => {
            const status = server.status;
            const disabled = server.config.enabled === false;
            return (
              <div
                key={server.name}
                className="flex min-w-0 items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-card)] px-3 py-2.5"
              >
                <Server
                  className="size-4 shrink-0 text-[var(--color-foreground-subtle)]"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate text-ui-base font-medium text-[var(--color-foreground)]">
                      {server.name}
                    </span>
                    <span className="shrink-0 rounded-sm bg-[var(--color-surface)] px-1.5 py-0.5 text-ui-xs text-[var(--color-foreground-subtle)]">
                      {server.config.type}
                    </span>
                  </div>
                  <div className="mt-0.5 min-w-0 text-ui-sm">
                    {status.kind === "failed" ? (
                      // 失败时摘要 + Info：分类文案与「处理建议 / 原始错误」popover
                      // （ZCode McpFailurePresentation 同职责）。
                      <McpFailurePresentation
                        error={status.error}
                        failureKind={status.failureKind}
                      />
                    ) : (
                      <div className="min-w-0 truncate text-[var(--color-foreground-subtle)]">
                        {statusLabel(snapshot.servers, server.name)}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    title={
                      disabled
                        ? t("mcpSettings.enabled")
                        : t("mcpSettings.status.disabled")
                    }
                    aria-pressed={!disabled}
                    disabled={saving}
                    onClick={() => void toggleServer(server.name, disabled)}
                    className="flex size-7 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] disabled:opacity-50"
                  >
                    {disabled ? (
                      <PlayCircle className="size-4" strokeWidth={1.8} />
                    ) : (
                      <PauseCircle className="size-4" strokeWidth={1.8} />
                    )}
                  </button>
                  <button
                    type="button"
                    title={t("mcpSettings.edit")}
                    aria-label={t("mcpSettings.edit")}
                    disabled={saving}
                    onClick={() => {
                      setFormError(null);
                      setDraft(draftFromServer(server.name, server.config));
                    }}
                    className="flex size-7 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] disabled:opacity-50"
                  >
                    <ChevronRight className="size-4" strokeWidth={1.8} />
                  </button>
                  <button
                    type="button"
                    title={t("mcpSettings.delete")}
                    aria-label={t("mcpSettings.delete")}
                    disabled={saving}
                    onClick={() => setDeleteTarget(server.name)}
                    className="flex size-7 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] hover:bg-[var(--color-danger-surface)] hover:text-[var(--color-danger)] disabled:opacity-50"
                  >
                    <Trash2 className="size-4" strokeWidth={1.8} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {draft ? (
        <McpServerDialog
          draft={draft}
          saving={saving}
          errorMessage={formError}
          highlightedSettingId={highlightedSettingId}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={() => void submitDraft()}
        />
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        titleId="mcp-delete-title"
        title={t("mcpSettings.deleteConfirm", { name: deleteTarget ?? "" })}
        destructive
        busy={saving}
        confirmLabel={t("mcpSettings.delete")}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

function McpServerDialog({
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
  const inputClass =
    "h-8 w-full rounded-md border border-[var(--color-input-border)] bg-[var(--color-input)] px-2.5 text-ui-base text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtlest)] focus:border-[var(--color-input-border-focused)]";
  const textareaClass =
    "min-h-16 w-full resize-y rounded-md border border-[var(--color-input-border)] bg-[var(--color-input)] px-2.5 py-1.5 font-mono text-ui-sm text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtlest)] focus:border-[var(--color-input-border-focused)]";

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--color-overlay)] p-4 animate-in fade-in-0 duration-100"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcp-server-dialog-title"
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-menu)] animate-in fade-in-0 zoom-in-95 duration-100"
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

import { useEffect, useState } from "react";
import {
  LoaderCircle,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from "lucide-react";
import type { McpServerConfig, McpServerView, McpSnapshot } from "@vela/shared";
import { checkEndpointUrl } from "@vela/shared";
import { t } from "../../i18n/messages.js";
import { useVelaServices } from "../../store/StoreProvider.js";
import { toast } from "../ui/toast.js";
import { Button } from "../ui/button.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import { McpFailurePresentation } from "./McpFailurePresentation.js";
import { McpServerDialog } from "./McpServerDialog.js";
import {
  SettingsResourceGroupHeader,
  SettingsResourceList,
} from "./SettingsControls.js";
import { cn } from "../../lib/cn.js";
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

function McpServerIcon({ statusKind }: { statusKind: string }) {
  return (
    <div
      className="relative flex size-9 shrink-0 items-center justify-center rounded-xl bg-background text-foreground-subtle"
      aria-hidden="true"
    >
      <Server className="size-4" strokeWidth={1.8} />
      <span className="absolute -bottom-1 -right-1 flex size-4 items-center justify-center rounded-full bg-background">
        <span
          className={cn(
            "size-2.5 rounded-full",
            statusKind === "connected" && "bg-success",
            statusKind === "connecting" && "bg-warning",
            statusKind === "failed" && "bg-danger",
            statusKind !== "connected" && statusKind !== "connecting" && statusKind !== "failed" && "bg-foreground-subtlest",
          )}
        />
      </span>
    </div>
  );
}

function McpServerSummary({
  server,
  servers,
}: {
  server: McpServerView;
  servers: McpSnapshot["servers"];
}) {
  const displayName =
    server.source === "plugin" && server.pluginName
      ? server.name.startsWith(`plugin:${server.pluginName}:`)
        ? server.name.slice(`plugin:${server.pluginName}:`.length)
        : server.name
      : server.name;
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
          {displayName}
        </span>
        <span className="inline-flex min-h-5 items-center rounded-md bg-surface px-1.5 py-0.5 text-ui-sm text-foreground-subtle ring-1 ring-border">
          {server.config.type}
        </span>
      </div>
      <div className="mt-0.5 min-w-0 text-ui-sm">
        {server.status.kind === "failed" ? (
          <McpFailurePresentation
            error={server.status.error}
            failureKind={server.status.failureKind}
          />
        ) : (
          <div className="min-w-0 truncate text-foreground-subtle">
            {statusLabel(servers, server.name)}
          </div>
        )}
      </div>
    </div>
  );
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
      if (server.source === "plugin" || server.name === draft.originalName) continue;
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
      if (server.source === "plugin") continue;
      servers[server.name] =
        server.name === name ? { ...server.config, enabled } : server.config;
    }
    await persist(servers);
  }

  async function confirmDelete(): Promise<void> {
    if (!snapshot || deleteTarget === null) return;
    const servers: Record<string, McpServerConfig> = {};
    for (const server of snapshot.servers) {
      if (server.source === "plugin" || server.name === deleteTarget) continue;
      servers[server.name] = server.config;
    }
    setDeleteTarget(null);
    await persist(servers);
  }

  const allServers = snapshot?.servers ?? [];
  // 插件 MCP 只读展示，用户配置列表与保存只覆盖 source !== "plugin" 的条目。
  const serverList = allServers.filter((server) => server.source !== "plugin");
  const pluginGroupMap = new Map<string, typeof allServers>();
  for (const server of allServers.filter((item) => item.source === "plugin")) {
    const key = server.pluginId?.trim() || server.pluginName?.trim() || "plugin";
    pluginGroupMap.set(key, [...(pluginGroupMap.get(key) ?? []), server]);
  }
  const pluginGroups = [...pluginGroupMap.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SettingsResourceGroupHeader
        title="已安装"
        count={serverList.length}
        actions={
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="icon-md"
              disabled={probing || saving}
              aria-label={t("mcpSettings.probe")}
              title={t("mcpSettings.probe")}
              onClick={() => void probe()}
            >
              {probing ? (
                <LoaderCircle className="size-3.5 animate-spin" strokeWidth={2} />
              ) : (
                <RefreshCw className="size-3.5" strokeWidth={2} />
              )}
            </Button>
            <Button
              variant="primary"
              size="md"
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
        }
      />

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
        <div className="px-1 py-6 text-ui-base text-foreground-subtle">
          {t("common.loading")}
        </div>
      ) : snapshot && serverList.length === 0 ? (
        <div className="overflow-hidden rounded-xl border border-dashed border-border">
          <div className="flex flex-col items-center justify-center gap-3 px-4 py-10 text-center">
            <p className="text-ui-base font-medium text-foreground">{t("mcpSettings.empty")}</p>
            <Button variant="outline" size="sm" onClick={() => { setFormError(null); setDraft(emptyDraft()); }}>
              <Plus className="size-4" strokeWidth={2} />
              {t("mcpSettings.add")}
            </Button>
          </div>
        </div>
      ) : (
        <SettingsResourceList
          items={serverList}
          getKey={(server) => server.name}
          renderItem={(server) => {
            const status = server.status;
            const disabled = server.config.enabled === false;
            const statusKind = disabled ? "disabled" : status.kind;
            return (
              <div
                onClick={() => {
                  if (saving) return;
                  setFormError(null);
                  setDraft(draftFromServer(server.name, server.config));
                }}
                className="grid cursor-default grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors hover:bg-hover"
              >
                <McpServerIcon statusKind={statusKind} />
                <McpServerSummary server={server} servers={allServers} />
                <div className="flex shrink-0 items-center gap-1" onClick={(event) => event.stopPropagation()}>
                  <button
                    type="button"
                    title={disabled ? t("mcpSettings.enabled") : t("mcpSettings.status.disabled")}
                    aria-label={disabled ? t("mcpSettings.enabled") : t("mcpSettings.status.disabled")}
                    aria-pressed={!disabled}
                    disabled={saving}
                    onClick={() => void toggleServer(server.name, disabled)}
                    className="flex size-7 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground disabled:opacity-50"
                  >
                    {disabled ? (
                      <PlayCircle className="size-4" strokeWidth={1.8} />
                    ) : (
                      <PauseCircle className="size-4" strokeWidth={1.8} />
                    )}
                  </button>
                  <button
                    type="button"
                    title={t("mcpSettings.delete")}
                    aria-label={t("mcpSettings.delete")}
                    disabled={saving}
                    onClick={() => setDeleteTarget(server.name)}
                    className="flex size-7 items-center justify-center rounded-md text-foreground-subtle hover:bg-danger-surface hover:text-danger disabled:opacity-50"
                  >
                    <Trash2 className="size-4" strokeWidth={1.8} />
                  </button>
                </div>
              </div>
            );
          }}
        />
      )}

      {pluginGroups.map(([pluginId, servers]) => (
        <section key={pluginId} className="space-y-2">
          <SettingsResourceGroupHeader
            title={servers[0]?.pluginName ?? pluginId}
            count={servers.length}
          />
          <SettingsResourceList
            items={servers}
            getKey={(server) => server.name}
            renderItem={(server) => {
              const disabled = server.config.enabled === false;
              const statusKind = disabled ? "disabled" : server.status.kind;
              return (
                <div className="grid cursor-default grid-cols-[auto_minmax(0,1fr)] items-center gap-3 px-4 py-3">
                  <McpServerIcon statusKind={statusKind} />
                  <McpServerSummary server={server} servers={allServers} />
                </div>
              );
            }}
          />
        </section>
      ))}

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

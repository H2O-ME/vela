import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import type {
  AgentColor,
  AgentPermissionMode,
  AgentSummary,
  AgentsListResult,
  SubAgentConfig,
} from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { useVelaServices } from "../../store/StoreProvider.js";
import { useWorkbench } from "../../store/workbench.js";
import { Button } from "../ui/button.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import {
  Field,
  SettingsGroupCard,
  Toggle,
  settingsInputClass,
  settingsSelectClass,
} from "./SettingsControls.js";

/**
 * 子智能体设置分区（照 ZCode `settings/SubagentsSection.tsx`）。
 *
 * 结构对齐的部分：
 * - 顶部「搜索 + 刷新 + 新建」工具栏，下面是**分组列表**（用户 → 内置）；
 * - 行内只放「头像 + 名称 + 工具徽标 + 描述 + 启停 + 删除」，点击行进入编辑；
 * - 用户项可编辑/删除，内置项只读（`readOnly`），启停只对用户项有意义；
 * - 删除走确认框（ZCode `confirmDialog`），失败提示不静默；
 * - 空态给出「新建」入口，而不是一片空白。
 *
 * 偏离（ZCode 有、Vela 不做）：
 * - 无作用域设备菜单（`PluginScopeMenu`）：Vela 单机单窗口，用户作用域恒为本机；
 * - 无模型覆盖控件（`SubagentModelOverrideControl`）与推理档位选择：
 *   `ISubagentsService` 没有 `setBuiltInModelOverride`，Vela 的 ModelSelection
 *   也没有 reasoningLevel（写了不会生效，因此不放控件）；
 * - 无插件分组：Vela 没有插件体系；
 * - 无「外部 Agent 导入」：Vela 没有跨产品导入源。
 */

type LoadState =
  | { status: "loading" }
  | { status: "ready"; result: AgentsListResult }
  | { status: "error"; message: string };

/** 表单草稿（与 `SubAgentConfig` 同形，只是字段都可空以支持编辑初值）。 */
interface AgentFormDraft {
  name: string;
  description: string;
  systemPrompt: string;
  color: AgentColor | "";
  permissionMode: AgentPermissionMode | "";
  maxTurns: string;
  toolsMode: "all" | "custom";
  toolsText: string;
  disallowedToolsText: string;
  injectAgentsMd: boolean;
}

const COLOR_OPTIONS: AgentColor[] = [
  "red",
  "blue",
  "green",
  "yellow",
  "purple",
  "orange",
  "pink",
  "cyan",
];

const PERMISSION_MODE_OPTIONS: AgentPermissionMode[] = [
  "default",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
  "plan",
];

function emptyDraft(): AgentFormDraft {
  return {
    name: "",
    description: "",
    systemPrompt: "",
    color: "",
    permissionMode: "",
    maxTurns: "",
    toolsMode: "all",
    toolsText: "",
    disallowedToolsText: "",
    injectAgentsMd: false,
  };
}

function draftFromAgent(agent: AgentSummary): AgentFormDraft {
  const allowsAll = !agent.tools || agent.tools.includes("*");
  return {
    name: agent.name,
    description: agent.description,
    systemPrompt: agent.systemPrompt,
    color: agent.color ?? "",
    permissionMode: agent.permissionMode ?? "",
    maxTurns: agent.maxTurns !== undefined ? String(agent.maxTurns) : "",
    toolsMode: allowsAll ? "all" : "custom",
    toolsText: allowsAll ? "" : (agent.tools ?? []).join(", "),
    disallowedToolsText: (agent.disallowedTools ?? []).join(", "),
    injectAgentsMd: agent.injectAgentsMd === true,
  };
}

/** 逗号/空白分隔的名单解析（与服务端 `parseToolSpecList` 同容忍度）。 */
function parseList(value: string): string[] {
  return value
    .split(/[,\s]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

function draftToConfig(draft: AgentFormDraft): SubAgentConfig {
  const maxTurns = Number(draft.maxTurns);
  const tools = draft.toolsMode === "all" ? ["*"] : parseList(draft.toolsText);
  const disallowedTools = parseList(draft.disallowedToolsText);
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    systemPrompt: draft.systemPrompt.trim(),
    ...(draft.color ? { color: draft.color } : {}),
    ...(draft.permissionMode ? { permissionMode: draft.permissionMode } : {}),
    ...(Number.isInteger(maxTurns) && maxTurns > 0 ? { maxTurns } : {}),
    tools,
    ...(disallowedTools.length > 0 ? { disallowedTools } : {}),
    ...(draft.injectAgentsMd ? { injectAgentsMd: true } : {}),
  };
}

export function SubagentsSettingsSection() {
  const services = useVelaServices();
  const activeProjectId = useWorkbench((state) => state.activeProjectId);
  const projects = useWorkbench((state) => state.projects);
  const activeProject = projects.find((project) => project.id === activeProjectId);
  const workspacePath = activeProject?.rootPath ?? "";

  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  /** 编辑中：null = 列表；{ agent: null } = 新建；{ agent } = 编辑。 */
  const [form, setForm] = useState<{ agent: AgentSummary | null } | null>(null);
  const [draft, setDraft] = useState<AgentFormDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgentSummary | null>(null);
  /** 按行记录写操作：只禁用该行，避免一次只读刷新把整表锁住。 */
  const [operatingIds, setOperatingIds] = useState<ReadonlySet<string>>(new Set());
  const requestSeq = useRef(0);

  const markOperating = useCallback((agentId: string, operating: boolean) => {
    setOperatingIds((current) => {
      if (current.has(agentId) === operating) return current;
      const next = new Set(current);
      if (operating) next.add(agentId);
      else next.delete(agentId);
      return next;
    });
  }, []);

  const load = useCallback(
    async (options: { block: boolean }) => {
      const seq = ++requestSeq.current;
      if (options.block) setState({ status: "loading" });
      else setRefreshing(true);
      try {
        const result = await services.subagentsService.list({ workspacePath });
        if (seq !== requestSeq.current) return;
        setState({ status: "ready", result });
      } catch (error) {
        if (seq !== requestSeq.current) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (seq === requestSeq.current) setRefreshing(false);
      }
    },
    [services, workspacePath],
  );

  useEffect(() => {
    void load({ block: true });
  }, [load]);

  const openForm = (agent: AgentSummary | null): void => {
    setForm({ agent });
    setDraft(agent ? draftFromAgent(agent) : emptyDraft());
    setFormError(null);
  };

  const closeForm = (): void => {
    setForm(null);
    setFormError(null);
  };

  async function save(): Promise<void> {
    if (!form || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const config = draftToConfig(draft);
      if (form.agent) {
        await services.subagentsService.updateAgent({
          agentId: form.agent.id,
          config,
          oldFilePath: form.agent.path,
          scope: form.agent.scope === "workspace" ? "workspace" : "user",
          ...(workspacePath ? { workspacePath } : {}),
        });
      } else {
        await services.subagentsService.createAgent({
          config,
          scope: "user",
        });
      }
      closeForm();
      await load({ block: false });
    } catch (error) {
      // 内部错误码不原样弹给用户之外，服务端文案本身就是可操作的说明
      //（"Name must be between 3 and 50 characters"），保留在表单内。
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function remove(agent: AgentSummary): Promise<void> {
    setDeleteTarget(null);
    markOperating(agent.id, true);
    try {
      await services.subagentsService.deleteAgent({
        agentId: agent.id,
        filePath: agent.path,
      });
      if (form?.agent?.id === agent.id) closeForm();
      await load({ block: false });
    } catch (error) {
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      markOperating(agent.id, false);
    }
  }

  async function toggle(agent: AgentSummary, enabled: boolean): Promise<void> {
    markOperating(agent.id, true);
    try {
      await services.subagentsService.setEnabled({ agentId: agent.id, enabled });
      await load({ block: false });
    } catch (error) {
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      markOperating(agent.id, false);
    }
  }

  const groups = useMemo(() => {
    if (state.status !== "ready") return { user: [], builtIn: [] };
    const normalizedQuery = query.trim().toLowerCase();
    const matches = (agent: AgentSummary): boolean =>
      normalizedQuery.length === 0 ||
      agent.name.toLowerCase().includes(normalizedQuery) ||
      agent.description.toLowerCase().includes(normalizedQuery);
    const agents = state.result.agents.filter(matches);
    return {
      user: agents.filter((agent) => agent.scope !== "built-in"),
      builtIn: agents.filter((agent) => agent.scope === "built-in"),
    };
  }, [state, query]);

  if (form) {
    return (
      <AgentFormView
        editing={form.agent}
        draft={draft}
        error={formError}
        saving={saving}
        onDraftChange={setDraft}
        onCancel={closeForm}
        onSave={() => void save()}
      />
    );
  }

  if (state.status === "loading") {
    return (
      <p className="px-1 text-ui-base text-[var(--color-foreground-subtle)]">
        {t("subagentsSettings.loading")}
      </p>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex flex-col gap-2">
        <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-3 py-2 text-ui-base text-[var(--color-destructive)]">
          {state.message}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void load({ block: true })}>
          <RefreshCw className="size-3.5" strokeWidth={1.8} />
          {t("subagentsSettings.refresh")}
        </Button>
      </div>
    );
  }

  const { capability, diagnostics } = state.result;
  const total = groups.user.length + groups.builtIn.length;

  return (
    <div className="space-y-6">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="flex h-7 items-center gap-1 text-ui-base font-medium text-[var(--color-foreground)]">
          <span>{t("subagentsSettings.count")}</span>
          <span className="text-ui-sm text-[var(--color-foreground-subtle)]">{total}</span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("subagentsSettings.searchPlaceholder")}
            aria-label={t("subagentsSettings.searchPlaceholder")}
            className={cn(settingsInputClass, "w-56")}
          />
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("subagentsSettings.refresh")}
            disabled={refreshing}
            onClick={() => void load({ block: false })}
          >
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} strokeWidth={1.8} />
          </Button>
          <Button variant="secondary" size="sm" onClick={() => openForm(null)}>
            <Plus className="size-3.5" strokeWidth={1.8} />
            {t("subagentsSettings.addNew")}
          </Button>
        </div>
      </div>

      {!capability.userScopeAvailable ? (
        <p className="rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-3 py-2 text-ui-base text-[var(--color-foreground-subtle)]">
          {t("subagentsSettings.userScopeDesktopOnly")}
        </p>
      ) : null}

      {diagnostics.length > 0 ? (
        <ul className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-ui-base text-[var(--color-foreground)]">
          {diagnostics.map((diagnostic, index) => (
            <li key={`${diagnostic.code}-${diagnostic.path ?? index}`} className="min-w-0">
              <div className="break-words">{diagnostic.message}</div>
              {diagnostic.path ? (
                <div className="break-all font-mono text-ui-xs text-[var(--color-foreground-subtle)]">
                  {diagnostic.path}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <AgentGroup
        title={t("subagentsSettings.group.user")}
        agents={groups.user}
        emptyTitle={query.trim() ? t("subagentsSettings.empty") : t("subagentsSettings.emptyTitle")}
        emptyDescription={t("subagentsSettings.emptyDescription")}
        onAdd={() => openForm(null)}
        onEdit={openForm}
        onDelete={setDeleteTarget}
        onToggle={(agent, enabled) => void toggle(agent, enabled)}
        operatingIds={operatingIds}
      />

      {groups.builtIn.length > 0 ? (
        <AgentGroup
          title={t("subagentsSettings.group.builtIn")}
          agents={groups.builtIn}
          operatingIds={operatingIds}
          onEdit={() => undefined}
          onDelete={() => undefined}
          onToggle={() => undefined}
        />
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        titleId="subagentsSettings.delete.title"
        title={t("subagentsSettings.delete.title")}
        description={t("subagentsSettings.delete.description", {
          name: deleteTarget?.name ?? "",
        })}
        confirmLabel={t("common.delete")}
        destructive
        onConfirm={() => {
          if (deleteTarget) void remove(deleteTarget);
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

/** 一个分组（ZCode `SettingsResourceGroupHeader` + `renderAgentList`）。 */
function AgentGroup({
  title,
  agents,
  emptyTitle,
  emptyDescription,
  onAdd,
  onEdit,
  onDelete,
  onToggle,
  operatingIds,
}: {
  title: string;
  agents: AgentSummary[];
  emptyTitle?: string;
  emptyDescription?: string;
  onAdd?(): void;
  onEdit(agent: AgentSummary): void;
  onDelete(agent: AgentSummary): void;
  onToggle(agent: AgentSummary, enabled: boolean): void;
  operatingIds: ReadonlySet<string>;
}) {
  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <h3 className="text-ui-base font-medium text-[var(--color-foreground)]">{title}</h3>
        <span className="text-ui-sm text-[var(--color-foreground-subtle)]">{agents.length}</span>
      </div>
      {agents.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--color-border)] bg-transparent px-4 py-10 text-center">
          <p className="text-ui-base font-medium text-[var(--color-foreground)]">{emptyTitle}</p>
          {emptyDescription ? (
            <p className="mt-1 text-ui-base text-[var(--color-foreground-subtle)]">
              {emptyDescription}
            </p>
          ) : null}
          {onAdd ? (
            <Button variant="secondary" size="sm" className="mt-4" onClick={onAdd}>
              <Plus className="size-3.5" strokeWidth={1.8} />
              {t("subagentsSettings.addNew")}
            </Button>
          ) : null}
        </div>
      ) : (
        <SettingsGroupCard>
          {agents.map((agent, index) => (
            <div key={agent.id}>
              {index > 0 ? <div className="h-px bg-[var(--color-border)]/50" /> : null}
              <AgentRow
                agent={agent}
                operating={operatingIds.has(agent.id)}
                onEdit={() => onEdit(agent)}
                onDelete={() => onDelete(agent)}
                onToggle={(enabled) => onToggle(agent, enabled)}
              />
            </div>
          ))}
        </SettingsGroupCard>
      )}
    </section>
  );
}

const COLOR_CLASS: Record<AgentColor, string> = {
  red: "bg-red-500",
  blue: "bg-blue-500",
  green: "bg-emerald-500",
  yellow: "bg-amber-500",
  purple: "bg-violet-500",
  orange: "bg-orange-500",
  pink: "bg-pink-500",
  cyan: "bg-cyan-500",
};

/** 一行子智能体（ZCode `AgentListRow` 的可见信息分层）。 */
function AgentRow({
  agent,
  operating,
  onEdit,
  onDelete,
  onToggle,
}: {
  agent: AgentSummary;
  operating: boolean;
  onEdit(): void;
  onDelete(): void;
  onToggle(enabled: boolean): void;
}) {
  const editable = agent.readOnly !== true && agent.scope !== "built-in";
  const allowsAll = !agent.tools || agent.tools.includes("*");
  const toolsLabel = allowsAll
    ? t("subagentsSettings.tools.all")
    : t("subagentsSettings.toolsCount", { count: String(agent.tools?.length ?? 0) });
  const initial = agent.name.slice(0, 1).toUpperCase();

  return (
    <div
      className={cn(
        "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors",
        editable && "cursor-default hover:bg-[var(--color-surface-hover)]",
      )}
      onClick={editable ? onEdit : undefined}
    >
      <div
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-xl text-ui-base font-semibold text-white",
          agent.color ? COLOR_CLASS[agent.color] : "bg-[var(--color-background)] text-[var(--color-foreground-subtle)]",
        )}
        aria-hidden="true"
      >
        {initial}
      </div>

      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
            {agent.name}
          </span>
          <AgentBadge>{toolsLabel}</AgentBadge>
          {agent.scope === "workspace" ? (
            <AgentBadge>{t("subagentsSettings.badge.workspace")}</AgentBadge>
          ) : null}
        </div>
        <p className="mt-0.5 line-clamp-2 text-ui-sm text-[var(--color-foreground-subtle)]">
          {agent.description || t("subagentsSettings.noDescription")}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-2" onClick={(event) => event.stopPropagation()}>
        <Toggle
          checked={agent.enabled}
          label={agent.name}
          disabled={!editable || operating}
          onChange={onToggle}
        />
        {editable ? (
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("common.delete")}
            disabled={operating}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" strokeWidth={1.8} />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function AgentBadge({ children }: { children: string }) {
  return (
    <span className="rounded-md bg-[var(--color-surface)] px-1.5 py-0.5 text-ui-xs text-[var(--color-foreground-subtle)]">
      {children}
    </span>
  );
}

/** 新建/编辑表单（ZCode `SubagentForm` 的字段集，去掉模型与作用域选择）。 */
function AgentFormView({
  editing,
  draft,
  error,
  saving,
  onDraftChange,
  onCancel,
  onSave,
}: {
  editing: AgentSummary | null;
  draft: AgentFormDraft;
  error: string | null;
  saving: boolean;
  onDraftChange(next: AgentFormDraft): void;
  onCancel(): void;
  onSave(): void;
}) {
  const update = <K extends keyof AgentFormDraft>(key: K, value: AgentFormDraft[K]): void =>
    onDraftChange({ ...draft, [key]: value });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-ui-xl font-semibold text-[var(--color-foreground)]">
            {editing ? t("subagentsSettings.edit") : t("subagentsSettings.addNew")}
          </h3>
          <p className="text-ui-base text-[var(--color-foreground-subtle)]">
            {editing ? t("subagentsSettings.editDescription") : t("subagentsSettings.addDescription")}
          </p>
        </div>
      </div>

      {error ? (
        <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-3 py-2 text-ui-base text-[var(--color-destructive)]">
          {error}
        </p>
      ) : null}

      <SettingsGroupCard>
        <div className="space-y-4 px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("subagentsSettings.form.name")} hint={t("subagentsSettings.form.nameHint")}>
              <input
                value={draft.name}
                onChange={(event) => update("name", event.target.value)}
                className={settingsInputClass}
                autoComplete="off"
              />
            </Field>
            <Field label={t("subagentsSettings.form.color")}>
              <select
                value={draft.color}
                onChange={(event) => update("color", event.target.value as AgentFormDraft["color"])}
                className={settingsSelectClass}
              >
                <option value="">{t("subagentsSettings.form.colorDefault")}</option>
                {COLOR_OPTIONS.map((color) => (
                  <option key={color} value={color}>
                    {color}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <Field label={t("subagentsSettings.form.description")}>
            <input
              value={draft.description}
              onChange={(event) => update("description", event.target.value)}
              className={settingsInputClass}
              autoComplete="off"
            />
          </Field>

          <Field label={t("subagentsSettings.form.systemPrompt")}>
            <textarea
              value={draft.systemPrompt}
              onChange={(event) => update("systemPrompt", event.target.value)}
              rows={8}
              className={cn(settingsInputClass, "h-auto py-2 font-mono text-ui-sm leading-5")}
            />
          </Field>
        </div>
      </SettingsGroupCard>

      <SettingsGroupCard>
        <div className="space-y-4 px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("subagentsSettings.form.toolsMode")}>
              <select
                value={draft.toolsMode}
                onChange={(event) =>
                  update("toolsMode", event.target.value as AgentFormDraft["toolsMode"])
                }
                className={settingsSelectClass}
              >
                <option value="all">{t("subagentsSettings.tools.all")}</option>
                <option value="custom">{t("subagentsSettings.form.toolsCustom")}</option>
              </select>
            </Field>
            <Field label={t("subagentsSettings.form.permissionMode")}>
              <select
                value={draft.permissionMode}
                onChange={(event) =>
                  update(
                    "permissionMode",
                    event.target.value as AgentFormDraft["permissionMode"],
                  )
                }
                className={settingsSelectClass}
              >
                <option value="">{t("subagentsSettings.form.permissionInherit")}</option>
                {PERMISSION_MODE_OPTIONS.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          {draft.toolsMode === "custom" ? (
            <Field
              label={t("subagentsSettings.form.tools")}
              hint={t("subagentsSettings.form.toolsHint")}
            >
              <input
                value={draft.toolsText}
                onChange={(event) => update("toolsText", event.target.value)}
                className={settingsInputClass}
                autoComplete="off"
                placeholder="Read, Grep, Glob"
              />
            </Field>
          ) : null}

          <Field label={t("subagentsSettings.form.disallowedTools")}>
            <input
              value={draft.disallowedToolsText}
              onChange={(event) => update("disallowedToolsText", event.target.value)}
              className={settingsInputClass}
              autoComplete="off"
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("subagentsSettings.form.maxTurns")}>
              <input
                value={draft.maxTurns}
                onChange={(event) => update("maxTurns", event.target.value.replace(/[^\d]/g, ""))}
                className={settingsInputClass}
                inputMode="numeric"
                autoComplete="off"
              />
            </Field>
            <div className="flex items-end">
              <label className="flex items-center gap-2 text-ui-base text-[var(--color-foreground)]">
                <Toggle
                  checked={draft.injectAgentsMd}
                  label={t("subagentsSettings.form.injectAgentsMd")}
                  onChange={(checked) => update("injectAgentsMd", checked)}
                />
                {t("subagentsSettings.form.injectAgentsMd")}
              </label>
            </div>
          </div>
        </div>
      </SettingsGroupCard>

      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" size="md" disabled={saving} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" size="md" disabled={saving} onClick={onSave}>
          {saving ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </div>
  );
}

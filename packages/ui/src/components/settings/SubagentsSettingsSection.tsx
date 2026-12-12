import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { AgentsListResult } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { useVelaServices } from "../../store/StoreProvider.js";
import { useWorkbench } from "../../store/workbench.js";
import { Button } from "../ui/button.js";
import { toast } from "../ui/toast.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import { settingsInputClass } from "./SettingsControls.js";
import { AgentGroup, SettingsPlaceholderCard } from "./SubagentsSettingsRows.js";
import { AgentFormView } from "./SubagentsAgentForm.js";
import {
  draftFromAgent,
  draftToConfig,
  emptyDraft,
  isEditableUserAgent,
  parseModelValue,
  type AgentFormDraft,
} from "./subagentsSettingsShared.js";
import { parseModelPickerValue } from "@vela/shared";
import type { AgentSummary } from "@vela/shared";

/**
 * 子智能体设置分区（照 ZCode `settings/SubagentsSection.tsx`）。
 *
 * 结构与交互对齐的部分：
 * - 顶部作用域条（本机 · 用户）+ 计数 + 搜索框；
 * - 分组头「已安装 N 项」+ 右侧「刷新 / 新建」；
 * - 行内：身份色头像 + 名称 + 工具徽标 + 描述 + 模型覆盖下拉 + 启停 + 删除；
 * - 内置项有模型覆盖下拉（即时写盘，不是表单草稿），但没有启停与删除；
 * - 空态是虚线卡（标题 + 说明 + 新建按钮），加载/搜索无结果是同款卡；
 * - 过渡走 `transition-colors` / `animate-in fade-in`，与设置页其余分区一致。
 *
 * 偏离（ZCode 有、Vela 不做，理由随条目）：
 * - 无「设备 / 远端作用域」菜单（`PluginScopeMenu`）：Vela 单机单窗口，
 *   作用域条只显示一个静态「本机 · 用户」标识；
 * - 无插件分组、无推理档位、无「打开用户子智能体目录」入口。
 */

type LoadState =
  | { status: "loading" }
  | { status: "ready"; result: AgentsListResult }
  | { status: "error"; message: string };

export function SubagentsSettingsSection() {
  const services = useVelaServices();
  const activeProjectId = useWorkbench((state) => state.activeProjectId);
  const projects = useWorkbench((state) => state.projects);
  const providers = useWorkbench((state) => state.providers);
  const activeProject = projects.find((project) => project.id === activeProjectId);
  const workspacePath = activeProject?.rootPath ?? "";

  const [state, setState] = useState<LoadState>({ status: "loading" });
  /**
   * 写操作错误与列表状态**分开**（ZCode 的 `error` 也是独立状态）。
   *
   * 原因：早先 `toggle` / `remove` / `setModelOverride` 的 catch 直接
   * `setState({ status: "error" })`，等于把「这个操作失败了」当成「整个列表
   * 不可用」——用户会看到红色横幅的同时下面还写着「已安装 0 项」，
   * 分不清是列表空了还是操作失败。现在失败只盖上一条提示，已有清单照常
   * 可读可重试；重试成功后提示自动消失。
   */
  const [actionError, setActionError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [form, setForm] = useState<{ agent: AgentSummary | null } | null>(null);
  const [draft, setDraft] = useState<AgentFormDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgentSummary | null>(null);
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
        // 列表重新读成功即视为「这条写操作已经没有遗留问题」，清掉旧提示。
        setActionError(null);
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
        await services.subagentsService.createAgent({ config, scope: "user" });
      }
      closeForm();
      toast(t("settings.savedHint"), { variant: "success" });
      await load({ block: false });
    } catch (error) {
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
        ...(agent.projectPath ? { workspacePath: agent.projectPath } : {}),
      });
      if (form?.agent?.id === agent.id) closeForm();
      await load({ block: false });
    } catch (error) {
      setActionError(errorMessage(error));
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
      setActionError(errorMessage(error));
    } finally {
      markOperating(agent.id, false);
    }
  }

  async function setModelOverride(
    agent: AgentSummary,
    model: string | undefined,
  ): Promise<void> {
    markOperating(agent.id, true);
    try {
      // 行内覆盖用 Picker 字符串传 `providerId/modelId$档位`（照 ZCode 边界），
      // 写盘时用 parseModelPickerValue 还原成含 options 的 ModelSelection。
      await services.subagentsService.setBuiltInModelOverride({
        agentName: agent.name as "general-purpose" | "Explore",
        modelSelection: model ? parseModelPickerValue(model) : undefined,
      });
      await load({ block: false });
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      markOperating(agent.id, false);
    }
  }

  const groups = useMemo(() => {
    if (state.status !== "ready") return { user: [], builtIn: [] };
    const normalizedQuery = query.trim().toLowerCase();
    // 照 ZCode `SubagentsSection` 的搜索字段集：名称 / 描述 / 模型 / 路径 /
    // 作用域 / 来源 / 工具 / 禁用工具。Vela 没有 skills 字段（见 agent-types.ts
    // 的省略说明），因此不伪造该项；systemPrompt 不进搜索，与 ZCode 一致。
    const matches = (agent: AgentSummary): boolean => {
      if (normalizedQuery.length === 0) return true;
      const model = agent.modelSelection
        ? `${agent.modelSelection.providerId}/${agent.modelSelection.modelId}`
        : "";
      const haystack = [
        agent.name,
        agent.description,
        model,
        agent.path,
        agent.scope,
        agent.source,
        ...(agent.tools ?? []),
        ...(agent.disallowedTools ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    };
    const agents = state.result.agents.filter(matches);
    return {
      user: agents.filter((agent) => isEditableUserAgent(agent)),
      builtIn: agents.filter((agent) => !isEditableUserAgent(agent)),
    };
  }, [state, query]);

  if (form) {
    return (
      <>
        <AgentFormView
          editing={form.agent}
          draft={draft}
          error={formError}
          saving={saving}
          providers={providers}
          onDraftChange={setDraft}
          onCancel={closeForm}
          onSave={() => void save()}
          onDelete={form.agent ? () => setDeleteTarget(form.agent) : undefined}
        />
        {/* 表单内的删除入口也要能弹确认框：早退分支里列表的确认框不在树上。 */}
        <DeleteConfirm
          target={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={(agent) => void remove(agent)}
        />
      </>
    );
  }

  const total = state.status === "ready" ? state.result.agents.length : 0;
  const hasQuery = query.trim().length > 0;

  return (
    <div className="space-y-6">
      {/* 作用域条 + 计数 + 搜索（ZCode 顶部工具行）。
          作用域条在 Vela 是**静态标识**（单机单窗口只有一个作用域），
          但照 ZCode 的 `PluginScopeMenu` 触发器外观渲染，并补上 `aria`
          说明它不可切换——否则用户会像点菜单一样反复点它。 */}
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div
          role="group"
          aria-label={t("subagentsSettings.scope.label")}
          className="flex h-8 items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-ui-base text-[var(--color-foreground)]"
        >
          <span
            className="size-1.5 rounded-full bg-[var(--color-foreground-subtle)]"
            aria-hidden="true"
          />
          <span>{t("subagentsSettings.scope.device")}</span>
          <span className="text-[var(--color-foreground-subtlest)]" aria-hidden="true">
            ·
          </span>
          <span className="text-[var(--color-foreground-subtle)]">
            {t("subagentsSettings.scope.user")}
          </span>
        </div>
        <div className="hidden h-4 w-px bg-[var(--color-border)] sm:block" aria-hidden="true" />
        <div className="flex h-7 items-center gap-1.5 text-ui-base font-medium text-[var(--color-foreground)]">
          <span>{t("settings.subagentsTitle")}</span>
          <span className="text-ui-sm font-normal text-[var(--color-foreground-subtle)]">
            {total}
          </span>
        </div>
        <div className="relative ml-auto w-full sm:w-64">
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("subagentsSettings.searchPlaceholder")}
            aria-label={t("subagentsSettings.searchPlaceholder")}
            className={cn(settingsInputClass, "h-8 pr-8")}
          />
          {/* 照 ZCode `SettingsSearchInput`：显式清除按钮，不只依赖浏览器
              原生 search 的清除图标（各浏览器呈现不一致）。 */}
          {hasQuery ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={t("subagentsSettings.searchClear")}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--color-foreground-subtlest)] transition-colors hover:text-[var(--color-foreground)]"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {state.status === "error" ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-[color-mix(in_srgb,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-3 py-2 text-ui-base text-[var(--color-destructive)]">
          <span className="min-w-0 truncate">{state.message}</span>
          <Button variant="ghost" size="sm" onClick={() => void load({ block: true })}>
            {t("common.refresh")}
          </Button>
        </div>
      ) : null}

      {/* 写操作失败只盖一条提示，不动已有清单（ZCode `error` 独立于列表状态）。
          可关闭：用户已经知道这条失败、只想继续看现有配置时不必等偏好写盘。 */}
      {actionError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-[color-mix(in_srgb,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-3 py-2 text-ui-base text-[var(--color-destructive)]"
        >
          <span className="min-w-0 break-words">{actionError}</span>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("common.close")}
            onClick={() => setActionError(null)}
          >
            <X className="size-3.5" strokeWidth={1.8} />
          </Button>
        </div>
      ) : null}

      {state.status === "ready" && !state.result.capability.userScopeAvailable ? (
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-ui-base text-[var(--color-foreground-subtle)]">
          {t("subagentsSettings.userScopeDesktopOnly")}
        </div>
      ) : null}

      {state.status === "ready" && state.result.diagnostics.length > 0 ? (
        <ul className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-ui-base text-[var(--color-foreground)]">
          {state.result.diagnostics.map((diagnostic, index) => (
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

      {state.status === "loading" ? (
        <SettingsPlaceholderCard label={t("common.loading")} />
      ) : hasQuery && groups.user.length === 0 && groups.builtIn.length === 0 ? (
        <SettingsPlaceholderCard label={t("subagentsSettings.empty")} />
      ) : (
        <div className="flex flex-col gap-6 animate-in fade-in-0 duration-150 motion-reduce:animate-none">
          <AgentGroup
            title={t("subagentsSettings.group.user")}
            countLabel={t("subagentsSettings.group.count", {
              count: String(groups.user.length),
            })}
            agents={groups.user}
            onAdd={() => openForm(null)}
            onRefresh={() => void load({ block: false })}
            refreshing={refreshing}
            emptyTitle={t("subagentsSettings.empty")}
            emptyDescription={t("subagentsSettings.emptyDescription")}
            onEdit={openForm}
            onDelete={setDeleteTarget}
            onToggle={(agent, enabled) => void toggle(agent, enabled)}
            operatingIds={operatingIds}
          />

          {groups.builtIn.length > 0 ? (
            <AgentGroup
              title={t("subagentsSettings.group.builtIn")}
              countLabel={t("subagentsSettings.group.count", {
                count: String(groups.builtIn.length),
              })}
              agents={groups.builtIn}
              operatingIds={operatingIds}
              providers={providers}
              onModelOverride={(agent, model) => void setModelOverride(agent, model)}
              onEdit={() => undefined}
              onDelete={() => undefined}
              onToggle={() => undefined}
            />
          ) : null}
        </div>
      )}

      <DeleteConfirm
        target={deleteTarget}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={(agent) => void remove(agent)}
      />
    </div>
  );
}

/** 把未知 throw 值收成可展示的一句话（RPC 错误已由 `rebuildRemoteError` 还原）。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 删除确认框（列表与表单共用一份，避免两处描述文案漂移）。 */
function DeleteConfirm({
  target,
  onCancel,
  onConfirm,
}: {
  target: AgentSummary | null;
  onCancel(): void;
  onConfirm(agent: AgentSummary): void;
}) {
  return (
    <ConfirmDialog
      open={target !== null}
      titleId="subagentsSettings.delete.title"
      title={t("subagentsSettings.delete.title")}
      description={t("subagentsSettings.delete.description", {
        name: target?.name ?? "",
      })}
      confirmLabel={t("common.delete")}
      destructive
      onConfirm={() => {
        if (target) onConfirm(target);
      }}
      onCancel={onCancel}
    />
  );
}

import { useMemo } from "react";
import { ChevronDown, Trash2, LoaderCircle, Plus, RefreshCcw } from "lucide-react";
import type { AgentSummary, ProviderView } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import { SettingsGroupCard, Toggle, settingsSelectClass } from "./SettingsControls.js";
import { WorkflowAgentFace } from "../workflow/WorkflowAgentFace.js";
import {
  agentFaceColor,
  allowsAllTools,
  isEditableUserAgent,
  supportsEnabledToggle,
  supportsModelOverride,
} from "./subagentsSettingsShared.js";

/**
 * 子智能体列表：分组、行、行内模型覆盖（ZCode `AgentGroup` / `AgentListRow` /
 * `SubagentModelOverrideControl` 的可见部分）。
 *
 * 从 `SubagentsSettingsSection.tsx` 抽出（行数上限）：这里只有渲染，
 * 数据加载与写操作仍在分区组件里。
 */

/** 一个分组（ZCode `SettingsResourceGroupHeader` + `renderAgentList`）。 */
export function AgentGroup({
  title,
  countLabel,
  agents,
  emptyTitle,
  emptyDescription,
  onAdd,
  onRefresh,
  refreshing,
  onEdit,
  onDelete,
  onToggle,
  onModelOverride,
  providers,
  operatingIds,
}: {
  title: string;
  countLabel: string;
  agents: AgentSummary[];
  emptyTitle?: string;
  emptyDescription?: string;
  onAdd?(): void;
  onRefresh?(): void;
  refreshing?: boolean;
  onEdit(agent: AgentSummary): void;
  onDelete(agent: AgentSummary): void;
  onToggle(agent: AgentSummary, enabled: boolean): void;
  onModelOverride?(agent: AgentSummary, model: string | undefined): void;
  providers?: readonly ProviderView[];
  operatingIds: ReadonlySet<string>;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
            {title}
          </span>
          <span className="shrink-0 text-ui-sm text-[var(--color-foreground-subtlest)]">
            {countLabel}
          </span>
        </div>
        {onAdd || onRefresh ? (
          <div className="flex items-center gap-2">
            {onRefresh ? (
              <Button
                variant="secondary"
                size="sm"
                aria-label={t("common.refresh")}
                disabled={refreshing}
                onClick={onRefresh}
              >
                <RefreshCcw
                  className={cn("size-3.5", refreshing && "animate-spin")}
                  strokeWidth={1.8}
                />
              </Button>
            ) : null}
            {onAdd ? (
              <Button variant="primary" size="sm" onClick={onAdd}>
                <Plus className="size-3.5" strokeWidth={1.8} />
                {t("subagentsSettings.addNew")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {agents.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[var(--color-border)] bg-transparent px-4 py-10 text-center">
          {emptyTitle ? (
            <div className="space-y-1">
              <div className="text-ui-base font-medium text-[var(--color-foreground)]">
                {emptyTitle}
              </div>
              {emptyDescription ? (
                <div className="text-ui-sm text-[var(--color-foreground-subtle)]">
                  {emptyDescription}
                </div>
              ) : null}
            </div>
          ) : null}
          {onAdd ? (
            <Button variant="secondary" size="sm" onClick={onAdd}>
              <Plus className="size-3.5" strokeWidth={1.8} />
              {t("subagentsSettings.addNew")}
            </Button>
          ) : null}
        </div>
      ) : (
        <SettingsGroupCard>
          {agents.map((agent, index) => (
            <div key={agent.id}>
              {index > 0 ? (
                <div className="h-px bg-[var(--color-border)]/50" aria-hidden="true" />
              ) : null}
              <AgentRow
                agent={agent}
                operating={operatingIds.has(agent.id)}
                providers={providers}
                onModelOverride={
                  onModelOverride ? (model) => onModelOverride(agent, model) : undefined
                }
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

/** 一行子智能体（ZCode `AgentListRow` 的可见信息分层）。 */
function AgentRow({
  agent,
  operating,
  providers,
  onModelOverride,
  onEdit,
  onDelete,
  onToggle,
}: {
  agent: AgentSummary;
  operating: boolean;
  providers?: readonly ProviderView[];
  onModelOverride?(model: string | undefined): void;
  onEdit(): void;
  onDelete(): void;
  onToggle(enabled: boolean): void;
}) {
  const editable = isEditableUserAgent(agent);
  const showToggle = supportsEnabledToggle(agent);
  const showModelControl = supportsModelOverride(agent) && onModelOverride !== undefined;
  // 有覆盖控件的行由控件本身表达模型，不再重复显示模型徽标（ZCode 同规则）。
  const showModelBadge = !showModelControl;
  const toolsLabel = allowsAllTools(agent.tools)
    ? t("subagentsSettings.tools.all")
    : t("subagentsSettings.toolsCount", { count: String(agent.tools?.length ?? 0) });
  const modelLabel = agent.modelSelection ? agent.modelSelection.modelId : null;

  return (
    <div
      className={cn(
        "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors",
        editable && "cursor-default hover:bg-[var(--color-surface-hover)]",
      )}
      onClick={editable ? onEdit : undefined}
    >
      {/* 头像：36px 中性底座 + 20px 瓦片脸（ZCode `AgentListRow` 同尺寸）。 */}
      <div
        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--color-background)]"
        aria-hidden="true"
      >
        <WorkflowAgentFace
          avatarIndex={undefined}
          name={agent.name}
          state="idle"
          idle
          color={agentFaceColor(agent)}
          className="size-5"
        />
      </div>

      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
            {agent.name}
          </span>
          {showModelBadge && modelLabel ? <AgentBadge>{modelLabel}</AgentBadge> : null}
          <AgentBadge>{toolsLabel}</AgentBadge>
          {agent.scope === "workspace" ? (
            <AgentBadge>{t("subagentsSettings.scope.workspace")}</AgentBadge>
          ) : null}
        </div>
        <p className="mt-0.5 line-clamp-2 text-ui-sm text-[var(--color-foreground-subtle)]">
          {agent.description || t("subagentsSettings.noDescription")}
        </p>
      </div>

      <div
        className="flex shrink-0 items-center gap-2"
        onClick={(event) => event.stopPropagation()}
      >
        {showModelControl ? (
          <ModelOverrideSelect
            agent={agent}
            providers={providers ?? []}
            disabled={operating}
            onChange={onModelOverride}
          />
        ) : null}
        {showToggle ? (
          <Toggle
            checked={agent.enabled}
            label={t("subagentsSettings.toggleAria", { name: agent.name })}
            disabled={operating}
            onChange={onToggle}
          />
        ) : null}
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

/** 内置项的模型覆盖下拉（ZCode `SubagentModelOverrideControl` 的 Vela 子集）。 */
function ModelOverrideSelect({
  agent,
  providers,
  disabled,
  onChange,
}: {
  agent: AgentSummary;
  providers: readonly ProviderView[];
  disabled: boolean;
  onChange(model: string | undefined): void;
}) {
  // 当前值来自服务端投影（内置项的 `modelSelection` 随 list 下发），
  // 选中即写盘、随后重拉——没有本地乐观态（ZCode 同语义）。
  const value = agent.modelSelection
    ? `${agent.modelSelection.providerId}/${agent.modelSelection.modelId}`
    : "";

  const options = useMemo(() => {
    const entries: Array<{ value: string; label: string }> = [];
    for (const provider of providers) {
      if (!provider.enabled) continue;
      for (const model of provider.models) {
        if (!model.enabled) continue;
        entries.push({
          value: `${provider.id}/${model.id}`,
          label: `${provider.name} · ${model.name}`,
        });
      }
    }
    // 当前覆盖值若已不在可用模型里（供应商被删 / 模型停用），把它补进选项，
    // 否则 select 会显示成空串、看起来像"继承默认"（ZCode 同处理）。
    if (value && !entries.some((entry) => entry.value === value)) {
      entries.unshift({ value, label: value });
    }
    return entries;
  }, [providers, value]);

  return (
    <div className="relative">
      <select
        value={value}
        disabled={disabled}
        aria-label={t("subagentsSettings.model.select")}
        onChange={(event) => {
          const next = event.target.value;
          onChange(next === "" ? undefined : next);
        }}
        className={cn(
          settingsSelectClass,
          "h-8 w-40 truncate pl-2.5 pr-7 text-ui-sm",
          disabled && "opacity-60",
        )}
      >
        <option value="">{t("subagentsSettings.model.inherit")}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--color-foreground-subtle)]"
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </div>
  );
}

function AgentBadge({ children }: { children: string }) {
  return (
    <span className="inline-flex min-h-5 items-center rounded-md bg-[var(--color-surface)] px-1.5 py-0.5 text-ui-sm text-[var(--color-foreground-subtle)] ring-1 ring-[var(--color-border)]">
      {children}
    </span>
  );
}

/** 加载 / 无结果的虚线卡（ZCode `PluginLoadingState` / `PluginSearchEmptyState`）。 */
export function SettingsPlaceholderCard({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--color-border)] bg-transparent px-4 py-10 text-center text-ui-base text-[var(--color-foreground-subtle)]">
      {label}
    </div>
  );
}

/** 保存中的按钮内容（分区与表单共用，避免各写一份 spinner）。 */
export function SavingButtonContent({ saving }: { saving: boolean }) {
  if (!saving) return <> </>;
  return (
    <>
      <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.8} />
    </>
  );
}

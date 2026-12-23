import { Trash2, LoaderCircle, Plus, RefreshCcw } from "lucide-react";
import type { AgentSummary, ProviderView } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import {
  SettingsResourceGroupHeader,
  SettingsResourceList,
  Toggle,
} from "./SettingsControls.js";
import { WorkflowAgentFace } from "../workflow/WorkflowAgentFace.js";
import { SettingsModelPicker } from "./SettingsModelPicker.js";
import {
  agentFaceColor,
  allowsAllTools,
  isEditableUserAgent,
  parseModelValue,
  supportsEnabledToggle,
  supportsModelOverride,
  toModelSelection,
} from "./subagentsSettingsShared.js";
import {
  isSubagentThoughtLevelAvailable,
  resolveModelThoughtOption,
} from "../../lib/modelThoughtOption.js";
import { getThoughtLevelLabel } from "../../lib/thoughtLevelOptions.js";
import { formatModelPickerValue } from "@vela/shared";
import {
  SubagentReasoningField,
  type SubagentReasoningFieldState,
} from "./SubagentReasoningField.js";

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
  const count = agents.length;
  return (
    <section className="space-y-4">
      <SettingsResourceGroupHeader
        title={title}
        count={count}
        actions={
          onAdd || onRefresh ? (
            <div className="flex items-center gap-2">
              {onRefresh ? (
                <Button
                  variant="outline"
                  size="icon-md"
                  aria-label={t("common.refresh")}
                  title={t("common.refresh")}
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
                <Button variant="primary" size="md" onClick={onAdd}>
                  <Plus className="size-3.5" strokeWidth={1.8} />
                  {t("subagentsSettings.addNew")}
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      />

      {agents.length === 0 ? (
        <div className="overflow-hidden rounded-xl border border-dashed border-border">
          <div className="flex flex-col items-center justify-center gap-3 px-4 py-10 text-center">
            {emptyTitle ? (
              <div className="space-y-1">
                <div className="text-ui-base font-medium text-foreground">
                  {emptyTitle}
                </div>
                {emptyDescription ? (
                  <div className="text-ui-base text-foreground-subtle">
                    {emptyDescription}
                  </div>
                ) : null}
              </div>
            ) : null}
            {onAdd ? (
              <Button variant="outline" size="sm" onClick={onAdd}>
                <Plus className="size-4" strokeWidth={1.8} />
                {t("subagentsSettings.addNew")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <SettingsResourceList
          items={agents}
          getKey={(agent) => agent.id}
          renderItem={(agent) => (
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
          )}
        />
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
  // 插件 agent 规范名是 `<plugin-name>:<agent>`；分组标题已表达来源，
  // 行内只显示裸名（ZCode `AgentListRow` 的 displayName 同规则）。
  const displayName =
    agent.source === "plugin" && agent.name.includes(":")
      ? agent.name.slice(agent.name.indexOf(":") + 1)
      : agent.name;

  return (
    <div
      className={cn(
        "grid cursor-default items-center gap-3 px-4 py-3 transition-colors",
        editable && "hover:bg-hover",
        showModelControl
          ? "grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-[auto_minmax(0,1fr)_auto]"
          : "grid-cols-[auto_minmax(0,1fr)_auto]",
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
            {displayName}
          </span>
          {showModelBadge && modelLabel ? <AgentBadge>{modelLabel}</AgentBadge> : null}
          <AgentBadge>{toolsLabel}</AgentBadge>
          {agent.scope === "workspace" ? (
            <AgentBadge>{t("subagentsSettings.scope.workspace")}</AgentBadge>
          ) : null}
        </div>
        <p className="mt-0.5 line-clamp-2 text-ui-sm text-foreground-subtle">
          {agent.description || t("subagentsSettings.noDescription")}
        </p>
      </div>

      <div
        className={cn(
          "flex items-center gap-2",
          showModelControl
            ? "col-span-2 min-w-0 flex-wrap justify-end sm:col-span-1 sm:shrink-0 sm:flex-nowrap"
            : "shrink-0",
        )}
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

  // 照 ZCode `SubagentModelOverrideControl`：行内覆盖同时管模型与推理档位，
  // 两者合起来是一个 ModelSelection。change 时用 Picker 字符串回传（照 ZCode
  // 的边界：持久化的是 selection 对象，字符串只在 UI 边界传递）。
  const selected = parseModelValue(value);
  const thoughtLevel = agent.modelSelection?.options?.reasoningLevel ?? "";
  const thoughtOption = selected
    ? resolveModelThoughtOption({
        providers,
        providerId: selected.providerId,
        modelId: selected.modelId,
        currentValue: thoughtLevel,
        formatLevelName: getThoughtLevelLabel,
      })
    : null;
  const thoughtLevelState: SubagentReasoningFieldState = thoughtOption
    ? { kind: "supported", option: thoughtOption }
    : selected
      ? { kind: "unsupported" }
      : { kind: "not-applicable" };
  const thoughtLevelInvalid =
    thoughtLevel.length > 0 &&
    !isSubagentThoughtLevelAvailable(thoughtLevelState, thoughtLevel);

  const commit = (nextModel: string, nextThoughtLevel: string): void => {
    const selection = toModelSelection(nextModel, nextThoughtLevel);
    onChange(selection ? formatModelPickerValue(selection) : undefined);
  };

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
      <SettingsModelPicker
        value={value}
        providers={providers}
        disabled={disabled}
        inheritLabel={t("subagentsSettings.model.inherit")}
        placeholderLabel={t("subagentsSettings.model.inherit")}
        ariaLabel={t("subagentsSettings.model.select")}
        onChange={(next) => {
          if (next === "") {
            onChange(undefined);
            return;
          }
          // 换模型时照 ZCode `completeNewModelSelection` 补目录声明的最高档。
          const parsed = parseModelValue(next);
          const levels = parsed && resolveModelThoughtOption({ providers, ...parsed })?.options;
          commit(next, levels?.at(-1)?.value ?? "");
        }}
      />
      <SubagentReasoningField
        state={thoughtLevelState}
        disabled={disabled}
        labelVisibilityClassName="hidden"
        onValueCommit={(nextThoughtLevel) => commit(value, nextThoughtLevel)}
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

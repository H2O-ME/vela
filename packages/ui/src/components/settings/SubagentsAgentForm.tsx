import { ChevronDown, LoaderCircle, Trash2 } from "lucide-react";
import type { AgentSummary, ProviderView } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import {
  isSubagentThoughtLevelAvailable,
  resolveModelThoughtOption,
} from "../../lib/modelThoughtOption.js";
import { getThoughtLevelLabel } from "../../lib/thoughtLevelOptions.js";
import { Button } from "../ui/button.js";
import {
  SubagentReasoningField,
  type SubagentReasoningFieldState,
} from "./SubagentReasoningField.js";
import {
  Field,
  SettingsGroupCard,
  Toggle,
  settingsInputClass,
  settingsSelectClass,
} from "./SettingsControls.js";
import { WorkflowAgentFace } from "../workflow/WorkflowAgentFace.js";
import {
  COLOR_OPTIONS,
  PERMISSION_MODE_OPTIONS,
  RISKY_TOOLS,
  SUBAGENT_WORKFLOW_COLOR,
  TOOL_OPTIONS,
  modelOptionGroups,
  parseModelValue,
  type AgentFormDraft,
} from "./subagentsSettingsShared.js";

/**
 * 新建 / 编辑子智能体表单（照 ZCode `SubagentForm` 的字段集与布局）。
 *
 * 从 `SubagentsSettingsSection.tsx` 抽出（行数上限）。表单是纯受控组件：
 * 草稿由分区组件持有，`dirty` 出口确认与保存都在分区侧（与设置页其余
 * 分区一致，切换分区时提示丢弃）。
 *
 * 逐条对齐 ZCode 的可见结构：
 * - 第一行是「名称 + 颜色 radiogroup（8 格，滑块跟随）+ 模型」三列；
 * - 工具是下拉（全部 / 自定义）+ 自定义时的多选网格，危险工具带红点；
 * - 最后一行是「注入 AGENTS.md」的整行开关；
 * - 底部操作区左侧是删除（仅编辑态），右侧保存 / 取消。
 */

export function AgentFormView({
  editing,
  draft,
  error,
  saving,
  providers,
  onDraftChange,
  onCancel,
  onSave,
  onDelete,
}: {
  editing: AgentSummary | null;
  draft: AgentFormDraft;
  error: string | null;
  saving: boolean;
  providers: readonly ProviderView[];
  onDraftChange(next: AgentFormDraft): void;
  onCancel(): void;
  onSave(): void;
  onDelete?(): void;
}) {
  const update = <K extends keyof AgentFormDraft>(key: K, value: AgentFormDraft[K]): void =>
    onDraftChange({ ...draft, [key]: value });

  const selectedColorIndex = draft.color ? COLOR_OPTIONS.indexOf(draft.color) : -1;
  const selectedTools = parseToolList(draft.toolsText);
  const toggleTool = (tool: string): void => {
    const next = selectedTools.includes(tool)
      ? selectedTools.filter((item) => item !== tool)
      : [...selectedTools, tool];
    update("toolsText", next.join(", "));
  };
  const handleToolsModeChange = (mode: AgentFormDraft["toolsMode"]): void => {
    // 从「全部」切到「自定义」时，ZCode 预选全部已知工具（`setSelectedTools([...TOOL_OPTIONS])`），
    // 避免用户看到空勾选而以为没有工具可用。
    onDraftChange({ ...draft, toolsMode: mode,
      toolsText: mode === "custom" && selectedTools.length === 0
        ? TOOL_OPTIONS.join(", ") : draft.toolsText });
  };
  // 照 ZCode `SubagentsSection.validate()`：名称 3–50 且只允许字母数字连字符，
  // 描述 / 系统提示词非空。服务侧 `validateUserAgentConfig` 是同一套约束，
  // 但原先只在保存时抛英文异常；这里提前给出字段级反馈，避免"提示写了规则、
  // 界面却不校验"的不一致（ZCode 的 nameError/descriptionError 同职责）。
  const trimmedName = draft.name.trim();
  const nameError =
    trimmedName.length === 0
      ? t("subagentsSettings.form.validation.nameRequired")
      : trimmedName.length < 3 ||
          trimmedName.length > 50 ||
          !/^[a-zA-Z0-9-]+$/.test(trimmedName)
        ? t("subagentsSettings.form.validation.nameFormat")
        : undefined;
  const descriptionError =
    draft.description.trim().length === 0
      ? t("subagentsSettings.form.validation.descriptionRequired")
      : undefined;
  const promptError =
    draft.systemPrompt.trim().length === 0
      ? t("subagentsSettings.form.validation.promptRequired")
      : undefined;

  // 照 ZCode `resolveSubagentThoughtOptionState`：从模型能力目录读档位候选，
  // 当前档位不在候选里即判非法（与 isSubagentThoughtLevelAvailable 同职责）。
  const selectedModel = parseModelValue(draft.model);
  const thoughtOption = selectedModel
    ? resolveModelThoughtOption({
        providers,
        providerId: selectedModel.providerId,
        modelId: selectedModel.modelId,
        currentValue: draft.thoughtLevel,
        formatLevelName: getThoughtLevelLabel,
      })
    : null;
  const thoughtLevelState: SubagentReasoningFieldState = thoughtOption
    ? { kind: "supported", option: thoughtOption }
    : selectedModel
      ? { kind: "unsupported" }
      : { kind: "not-applicable" };
  const thoughtLevelInvalid =
    draft.thoughtLevel.trim().length > 0 &&
    !isSubagentThoughtLevelAvailable(thoughtLevelState, draft.thoughtLevel);
  const canSave =
    !nameError &&
    !descriptionError &&
    !promptError &&
    !thoughtLevelInvalid;

  return (
    <form
      className="space-y-6 animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave && !saving) onSave();
      }}
    >
      <div className="space-y-1">
        <button
          type="button"
          onClick={onCancel}
          className="text-ui-sm text-[var(--color-foreground-subtle)] transition-colors hover:text-[var(--color-foreground)]"
        >
          {t("subagentsSettings.backToList")}
        </button>
        <h3 className="text-ui-xl font-semibold text-[var(--color-foreground)]">
          {editing ? t("subagentsSettings.edit") : t("subagentsSettings.addNew")}
        </h3>
        <p className="text-ui-base text-[var(--color-foreground-subtle)]">
          {editing ? t("subagentsSettings.editDescription") : t("subagentsSettings.addDescription")}
        </p>
      </div>

      {error ? (
        <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-3 py-2 text-ui-base text-[var(--color-destructive)]">
          {error}
        </p>
      ) : null}

      {/* 名称 / 颜色 / 模型三列（ZCode 同一行 md 三列）。 */}
      <div className="grid gap-4 md:grid-cols-[minmax(12rem,14rem)_auto_minmax(0,1fr)] md:items-start">
        <Field
          label={t("subagentsSettings.form.name")}
          hint={t("subagentsSettings.form.nameHint")}
          error={nameError}
        >
          <input
            value={draft.name}
            onChange={(event) => update("name", event.target.value)}
            className={settingsInputClass}
            placeholder="code-reviewer"
            autoComplete="off"
          />
        </Field>

        <Field label={t("subagentsSettings.form.color")}>
          <div
            role="radiogroup"
            aria-label={t("subagentsSettings.form.color")}
            className="relative inline-grid w-56 grid-cols-8 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-1"
          >
            {/* 滑块位置由选中色索引决定，过渡只动 left（ZCode 同款）。 */}
            {selectedColorIndex >= 0 ? (
              <span
                className="pointer-events-none absolute top-0.5 size-7 rounded-xl border-2 border-[var(--color-border)] bg-[var(--color-background)] transition-[left]"
                style={{
                  left: `calc(0.125rem + ((100% - 0.5rem) / ${COLOR_OPTIONS.length}) * ${selectedColorIndex})`,
                }}
                aria-hidden="true"
              />
            ) : null}
            {COLOR_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={draft.color === option}
                aria-label={t(`subagentsSettings.color.${option}`)}
                className="relative z-10 flex size-6 items-center justify-center rounded-lg outline-none transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
                onClick={() => update("color", draft.color === option ? "" : option)}
              >
                <WorkflowAgentFace
                  avatarIndex={undefined}
                  name={draft.name || option}
                  state="idle"
                  idle
                  color={SUBAGENT_WORKFLOW_COLOR[option]}
                  className="size-5"
                />
              </button>
            ))}
          </div>
        </Field>

        <Field label={t("subagentsSettings.form.model")}>
          <div className="flex flex-col gap-2">
            <SelectShell>
              <select
                value={draft.model ?? ""}
                onChange={(event) => {
                  // 照 ZCode `handleModelChange`：用户主动换模型时按目录补最高档；
                  // 已有选择的恢复不走这里，不会被静默补档。
                  const nextModel = event.target.value;
                  const selected = parseModelValue(nextModel);
                  const levels = selected
                    ? providers
                        .find((provider) => provider.id === selected.providerId)
                        ?.models.find((model) => model.id === selected.modelId)
                        ?.thoughtLevels
                    : undefined;
                  onDraftChange({
                    ...draft,
                    model: nextModel,
                    thoughtLevel: levels?.at(-1) ?? "",
                  });
                }}
                className={settingsSelectClass}
              >
                <option value="">{t("subagentsSettings.model.defaultMain")}</option>
                {modelOptionGroups(providers).map((group) => (
                  <optgroup key={group.provider} label={group.provider}>
                    {group.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </SelectShell>
            <SubagentReasoningField
              state={thoughtLevelState}
              disabled={saving}
              labelVisibilityClassName="inline-flex min-w-0"
              onValueCommit={(value) => update("thoughtLevel", value)}
            />
            {thoughtLevelInvalid ? (
              <p className="text-ui-xs text-[var(--color-destructive)]">
                {t("subagentsSettings.form.validation.thoughtLevelUnavailable")}
              </p>
            ) : null}
          </div>
        </Field>
      </div>

      <Field label={t("subagentsSettings.form.description")} error={descriptionError}>
        <input
          value={draft.description}
          onChange={(event) => update("description", event.target.value)}
          className={settingsInputClass}
          placeholder={t("subagentsSettings.form.descriptionPlaceholder")}
          autoComplete="off"
        />
      </Field>

      {/* 工具：下拉（全部 / 自定义）+ 自定义多选网格。 */}
      <div className="space-y-2">
        <div className="text-ui-base font-medium text-[var(--color-foreground)]">
          {t("subagentsSettings.form.tools")}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SelectShell>
            <select
              value={draft.toolsMode}
              onChange={(event) =>
                handleToolsModeChange(event.target.value as AgentFormDraft["toolsMode"])
              }
              className={settingsSelectClass}
            >
              <option value="all">{t("subagentsSettings.toolsMode.all")}</option>
              <option value="custom">{t("subagentsSettings.toolsMode.custom")}</option>
            </select>
          </SelectShell>
          <span className="min-w-0 text-ui-base text-[var(--color-foreground-subtle)]">
            {draft.toolsMode === "all"
              ? t("subagentsSettings.form.toolsAllHint")
              : t("subagentsSettings.toolsSelected", {
                  count: String(selectedTools.length),
                })}
          </span>
        </div>
        {draft.toolsMode === "custom" ? (
          <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-1">
            <div className="grid max-h-72 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
              {TOOL_OPTIONS.map((tool) => (
                <ToolCheckbox
                  key={tool}
                  checked={selectedTools.includes(tool)}
                  label={tool}
                  riskLevel={RISKY_TOOLS.has(tool) ? "risky" : undefined}
                  onToggle={() => toggleTool(tool)}
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <Field label={t("subagentsSettings.form.systemPrompt")} error={promptError}>
        <textarea
          value={draft.systemPrompt}
          onChange={(event) => update("systemPrompt", event.target.value)}
          rows={3}
          placeholder={t("subagentsSettings.form.systemPromptPlaceholder")}
          className={cn(
            settingsInputClass,
            "max-h-56 min-h-16 resize-y overflow-y-auto py-2 font-mono text-ui-sm leading-5",
          )}
        />
      </Field>

      {/* 高级项：ZCode 的 `SubagentForm` 不在主表单里暴露这三项（它只在保存时
          原样回传 initial 的值），Vela 把它们显式做出来——否则用户无法解除
          一条早先写进 Markdown 的禁用工具/权限模式/轮数上限。 */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("subagentsSettings.form.permissionMode")}>
          <SelectShell>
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
                  {t(`subagentsSettings.permissionMode.${mode}` as Parameters<typeof t>[0])}
                </option>
              ))}
            </select>
          </SelectShell>
        </Field>
        <Field label={t("subagentsSettings.form.maxTurns")}>
          <input
            value={draft.maxTurns}
            onChange={(event) => update("maxTurns", event.target.value.replace(/[^\d]/g, ""))}
            className={settingsInputClass}
            inputMode="numeric"
            placeholder={t("subagentsSettings.form.maxTurnsPlaceholder")}
            autoComplete="off"
          />
        </Field>
      </div>

      <Field
        label={t("subagentsSettings.form.disallowedTools")}
        hint={t("subagentsSettings.form.disallowedToolsHint")}
      >
        <input
          value={draft.disallowedToolsText}
          onChange={(event) => update("disallowedToolsText", event.target.value)}
          className={settingsInputClass}
          autoComplete="off"
          placeholder="Bash(git:*), Write"
        />
      </Field>

      {/* 整行开关（ZCode 同布局：左标题、右开关）。 */}
      <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5">
        <p className="min-w-0 text-ui-base font-medium text-[var(--color-foreground)]">
          {t("subagentsSettings.form.injectAgentsMd")}
        </p>
        <Toggle
          checked={draft.injectAgentsMd}
          label={t("subagentsSettings.form.injectAgentsMd")}
          onChange={(checked) => update("injectAgentsMd", checked)}
        />
      </div>

      <div className="flex items-center justify-between gap-3">
        <div>
          {editing && onDelete ? (
            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={saving}
              onClick={onDelete}
              className="text-[var(--color-destructive)]"
            >
              <Trash2 className="size-3.5" strokeWidth={1.8} />
              {t("subagentsSettings.form.deleteInForm")}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="md" disabled={saving} onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={!canSave || saving}>
            {saving ? (
              <>
                <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.8} />
                {t("common.saving")}
              </>
            ) : (
              t("common.save")
            )}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** 原生 select 的下拉箭头壳（`settingsSelectClass` 带 `appearance-none`）。 */
function SelectShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative">
      {children}
      <ChevronDown
        className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--color-foreground-subtle)]"
        strokeWidth={1.8}
        aria-hidden="true"
      />
    </div>
  );
}

/** 工具多选行（ZCode `ToolCheckbox`：勾选框 + 名称 + 危险工具红点）。 */
function ToolCheckbox({
  checked,
  label,
  riskLevel,
  onToggle,
}: {
  checked: boolean;
  label: string;
  riskLevel?: "risky";
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onToggle}
      className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
    >
      <span className="flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
        <span
          className={cn(
            "flex size-4 items-center justify-center rounded-sm border transition-colors",
            checked
              ? "border-[var(--color-ring)] bg-[var(--color-ring)] text-[var(--color-background)]"
              : "border-[var(--color-border)] bg-transparent text-transparent",
          )}
        >
          <svg viewBox="0 0 16 16" className="size-3.5" fill="none" aria-hidden="true">
            <path
              d="M3.5 8.5 6.5 11.5 12.5 5"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </span>
      <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-[var(--color-foreground)]">
        {label}
      </span>
      {riskLevel === "risky" ? (
        <span className="size-1.5 shrink-0 rounded-full bg-[var(--color-destructive)]" aria-hidden="true" />
      ) : null}
    </button>
  );
}

function parseToolList(value: string): string[] {
  return value
    .split(/[,\s]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
}


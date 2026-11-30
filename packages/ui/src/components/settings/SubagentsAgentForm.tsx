import { ChevronDown, LoaderCircle } from "lucide-react";
import type { AgentSummary } from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t } from "../../i18n/messages.js";
import { Button } from "../ui/button.js";
import {
  Field,
  SettingsGroupCard,
  Toggle,
  settingsInputClass,
  settingsSelectClass,
} from "./SettingsControls.js";
import {
  COLOR_OPTIONS,
  PERMISSION_MODE_OPTIONS,
  type AgentFormDraft,
} from "./subagentsSettingsShared.js";

/**
 * 新建 / 编辑子智能体表单（ZCode `SubagentForm` 的字段集）。
 *
 * 从 `SubagentsSettingsSection.tsx` 抽出（行数上限）。表单是纯受控组件：
 * 草稿由分区组件持有，`dirty` 出口确认与保存都在分区侧（与设置页其余
 * 分区一致，切换分区时提示丢弃）。
 */
export function AgentFormView({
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
    <div className="space-y-4 animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none">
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

      <SettingsGroupCard>
        <div className="space-y-4 px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("subagentsSettings.form.name")}
              hint={t("subagentsSettings.form.nameHint")}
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
              <SelectShell>
                <select
                  value={draft.color}
                  onChange={(event) =>
                    update("color", event.target.value as AgentFormDraft["color"])
                  }
                  className={settingsSelectClass}
                >
                  <option value="">{t("subagentsSettings.form.colorDefault")}</option>
                  {COLOR_OPTIONS.map((color) => (
                    <option key={color} value={color}>
                      {t(`subagentsSettings.color.${color}` as Parameters<typeof t>[0])}
                    </option>
                  ))}
                </select>
              </SelectShell>
            </Field>
          </div>

          <Field label={t("subagentsSettings.form.description")}>
            <input
              value={draft.description}
              onChange={(event) => update("description", event.target.value)}
              className={settingsInputClass}
              placeholder={t("subagentsSettings.form.descriptionPlaceholder")}
              autoComplete="off"
            />
          </Field>

          <Field label={t("subagentsSettings.form.systemPrompt")}>
            <textarea
              value={draft.systemPrompt}
              onChange={(event) => update("systemPrompt", event.target.value)}
              rows={8}
              placeholder={t("subagentsSettings.form.systemPromptPlaceholder")}
              className={cn(settingsInputClass, "h-auto py-2 font-mono text-ui-sm leading-5")}
            />
          </Field>
        </div>
      </SettingsGroupCard>

      <SettingsGroupCard>
        <div className="space-y-4 px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("subagentsSettings.form.toolsMode")}>
              <SelectShell>
                <select
                  value={draft.toolsMode}
                  onChange={(event) =>
                    update("toolsMode", event.target.value as AgentFormDraft["toolsMode"])
                  }
                  className={settingsSelectClass}
                >
                  <option value="all">{t("subagentsSettings.toolsMode.all")}</option>
                  <option value="custom">{t("subagentsSettings.toolsMode.custom")}</option>
                </select>
              </SelectShell>
            </Field>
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
                placeholder={t("subagentsSettings.form.maxTurnsPlaceholder")}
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

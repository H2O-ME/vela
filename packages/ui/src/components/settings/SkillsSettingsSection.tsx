import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  WandSparkles,
  X,
} from "lucide-react";
import type {
  SkillDiagnostic,
  SkillScope,
  SkillSummary,
  SkillsCapability,
  SkillsListResult,
} from "@vela/shared";
import { cn } from "../../lib/cn.js";
import { t, type MessageId } from "../../i18n/messages.js";
import { useVelaServices } from "../../store/StoreProvider.js";
import { useWorkbench } from "../../store/workbench.js";
import { Button } from "../ui/button.js";
import { toast } from "../ui/toast.js";
import { SettingsGroupCard, Toggle } from "./SettingsControls.js";

/**
 * 技能设置分区。
 *
 * 结构与交互照 ZCode `settings/SkillsSection.tsx:166-1000` 移植，
 * 按 Vela 已有能力裁剪：
 *
 * 照抄的不变量（ZCode 源码注释同理由）：
 * - **开关即时写盘，不是表单草稿**：`setEnabled` 成功后再重拉列表，
 *   **没有乐观更新、没有失败回滚、没有 loading/disabled 态**。
 *   本地先翻转再请求会让"UI 说开、磁盘说关"的窗口期存在。
 * - **mutation 后显式重拉**，不存在 `onDynamicXxx` 订阅。
 * - **行内只有 图标 + 名称 + 单行描述 + 开关**；scope、路径、`_meta` 字段
 *   只在详情弹窗（ZCode `renderSkillRow` 与详情 Dialog 的信息分层）。
 * - **`plugin` 作用域不显示开关**（Vela 当前不产出 plugin，但判据保留）。
 * - **诊断条数 ≠ 失败技能数**，severity 只有 error / warning 两级。
 * - **空态优先级**：未就绪 → 加载中 → 列表（含"暂无描述"兜底）。
 *
 * 偏离（ZCode 有、Vela 不做，理由随条目写）：
 * - 没有 导入 / 新建 / 删除 / 复制到通用目录 / 远程同步 / 搜索框：
 *   这些依赖 Vela 不存在的服务（外部 Agent 扫描、插件市场、远程目标）。
 *   对应地也不放按钮——空按钮比缺功能更糟。
 * - 没有"搜索无结果"分支：没有搜索框就没有该状态。
 * - 加载骨架用 `Button` 之外的纯文本行，ZCode 用 `PluginLoadingState`。
 */

type SkillsLoadState =
  | { status: "loading" }
  | { status: "ready"; result: SkillsListResult }
  | { status: "error"; message: string };

/** scope 徽标文案（ZCode `renderScopeLabel` 简化版，无 plugin 分支）。 */
function scopeLabel(scope: SkillScope, workspaceName: string | null): string {
  if (scope === "workspace") {
    return workspaceName ?? t("skillsSettings.scope.workspaceFallback");
  }
  if (scope === "user") return t("skillsSettings.scope.personal");
  return t("skillsSettings.scope.plugin");
}

export function SkillsSettingsSection() {
  const services = useVelaServices();
  const activeProjectId = useWorkbench((state) => state.activeProjectId);
  const projects = useWorkbench((state) => state.projects);
  const activeProject = projects.find(
    (project) => project.id === activeProjectId,
  );
  const workspacePath = activeProject?.rootPath ?? null;
  const workspaceName = activeProject?.name ?? null;

  const [state, setState] = useState<SkillsLoadState>({ status: "loading" });
  /**
   * 写操作错误与列表状态分开（ZCode 的 `error` 也是独立状态）。
   *
   * 原因：早先 `setEnabled` 的 catch 直接 `setState({ status: "error" })`，
   * 把「这一条开关失败」当成「整个技能列表不可用」——红色横幅和列表同时
   * 出现，用户分不清是技能没了还是切换失败。现在失败只盖上一条可关闭提示，
   * 清单照常可读可重试；下一次读成功自动清掉。
   */
  const [actionError, setActionError] = useState<string | null>(null);
  /** 详情弹窗：ZCode 用 Dialog；Vela 用行内展开（无 Dialog 原语依赖）。 */
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [togglingIds, setTogglingIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  /**
   * 请求代次：切换项目或点刷新时递增，迟到回包直接丢弃。
   * ZCode `latestRequestIdRef` 同语义（`:327-345`）。
   */
  const requestSeq = useRef(0);

  async function load(options: { block: boolean }): Promise<void> {
    if (!workspacePath) {
      setState({
        status: "ready",
        result: {
          skills: [],
          capability: { userScopeAvailable: true },
          diagnostics: [],
        },
      });
      return;
    }
    const seq = ++requestSeq.current;
    if (options.block) setState({ status: "loading" });
    try {
      const result = await services.skillsService.list({ workspacePath });
      if (seq !== requestSeq.current) return;
      setState({ status: "ready", result });
      setActionError(null);
    } catch (error) {
      if (seq !== requestSeq.current) return;
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  useEffect(() => {
    void load({ block: true });
    // 项目切换要重新扫（技能根随 cwd 变化）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath]);

  async function setEnabled(
    skill: SkillSummary,
    enabled: boolean,
  ): Promise<void> {
    if (!workspacePath) return;
    // 防重复点击：同一技能的写请求在飞时不再发第二条。
    if (togglingIds.has(skill.id)) return;
    setTogglingIds((current) => new Set(current).add(skill.id));
    try {
      await services.skillsService.setEnabled({
        workspacePath,
        skillId: skill.id,
        enabled,
      });
      // 成功后重拉：开关状态以服务端回包为准（无乐观更新）。
      await load({ block: false });
      toast(t("settings.savedHint"), { variant: "success" });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setTogglingIds((current) => {
        const next = new Set(current);
        next.delete(skill.id);
        return next;
      });
    }
  }

  if (!workspacePath) {
    return (
      <p className="rounded-xl border border-dashed border-[var(--color-border)] px-4 py-10 text-center text-ui-base text-[var(--color-foreground-subtle)]">
        {t("skillsSettings.noWorkspace")}
      </p>
    );
  }

  if (state.status === "loading") {
    return (
      <p className="px-1 text-ui-base text-[var(--color-foreground-subtle)]">
        {t("skillsSettings.loading")}
      </p>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex flex-col gap-2">
        <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-3 py-2 text-ui-base text-[var(--color-destructive)]">
          {state.message}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void load({ block: true })}
        >
          <RefreshCw className="size-3.5" strokeWidth={1.8} />
          {t("skillsSettings.refresh")}
        </Button>
      </div>
    );
  }

  const { skills, capability, diagnostics } = state.result;
  const errorCount = diagnostics.filter(
    (item) => item.severity === "error",
  ).length;
  const warningCount = diagnostics.length - errorCount;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-ui-base text-[var(--color-foreground-subtle)]">
          {t("skillsSettings.description")}
        </p>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("skillsSettings.refresh")}
          onClick={() => void load({ block: false })}
        >
          <RefreshCw className="size-3.5" strokeWidth={1.8} />
        </Button>
      </div>

      {!capability.userScopeAvailable ? (
        <p className="rounded-lg border border-[var(--color-border)] bg-[var(--color-card)] px-3 py-2 text-ui-base text-[var(--color-foreground-subtle)]">
          {t("skillsSettings.userScopeDesktopOnly")}
        </p>
      ) : null}

      {/* 写操作失败只盖一条提示，不动已有清单（ZCode `error` 独立于列表状态）。 */}
      {actionError ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-[color-mix(in_srgb,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-3 py-2 text-ui-base text-[var(--color-destructive)]"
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

      {diagnostics.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-amber-500/40 bg-amber-500/10 text-ui-base text-[var(--color-foreground)]">
          <button
            type="button"
            aria-expanded={diagnosticsOpen}
            aria-label={
              diagnosticsOpen
                ? t("skillsSettings.diagnostics.collapse")
                : t("skillsSettings.diagnostics.expand")
            }
            onClick={() => setDiagnosticsOpen((open) => !open)}
            className="flex w-full items-center gap-2 px-3 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)]"
          >
            {diagnosticsOpen ? (
              <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.8} />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.8} />
            )}
            <AlertTriangle
              className="size-3.5 shrink-0 text-amber-500"
              strokeWidth={1.8}
            />
            <span className="flex-1 truncate font-medium">
              {t("skillsSettings.diagnostics.summary", {
                errorCount,
                warningCount,
              })}
            </span>
          </button>
          {diagnosticsOpen ? (
            <ul className="space-y-1 border-t border-amber-500/30 px-3 py-2">
              {diagnostics.map((diagnostic, index) => (
                <DiagnosticItem
                  diagnostic={diagnostic}
                  key={`${diagnostic.code}-${diagnostic.path ?? "no-path"}-${index}`}
                />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {skills.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--color-border)] bg-transparent px-4 py-10 text-center">
          <p className="text-ui-base font-medium text-[var(--color-foreground)]">
            {t("skillsSettings.emptyTitle")}
          </p>
          <p className="mt-1 text-ui-base text-[var(--color-foreground-subtle)]">
            {t("skillsSettings.emptyDescription")}
          </p>
        </div>
      ) : (
        <SettingsGroupCard>
          {skills.map((skill, index) => (
            <div key={skill.id}>
              {index > 0 ? (
                <div className="h-px bg-[var(--color-border)]/50" />
              ) : null}
              <SkillRow
                skill={skill}
                workspaceName={workspaceName}
                expanded={expandedId === skill.id}
                onToggleExpanded={() =>
                  setExpandedId((current) =>
                    current === skill.id ? null : skill.id,
                  )
                }
                onSetEnabled={(enabled) => void setEnabled(skill, enabled)}
              />
            </div>
          ))}
        </SettingsGroupCard>
      )}
    </div>
  );
}

/**
 * 一行技能（ZCode `renderSkillRow` 的信息分层）。
 *
 * 行内：图标（Vela 无插件头像，统一 `WandSparkles`）+ 名称 + 单行描述 + 开关。
 * 详情（点击名称展开）：scope、路径、`_meta` 字段。
 */
function SkillRow({
  skill,
  workspaceName,
  expanded,
  onToggleExpanded,
  onSetEnabled,
}: {
  skill: SkillSummary;
  workspaceName: string | null;
  expanded: boolean;
  onToggleExpanded(): void;
  onSetEnabled(enabled: boolean): void;
}) {
  // Vela 当前不产出 plugin 作用域；判据保留以对齐 ZCode（:638）。
  const showToggle = skill.scope !== "plugin";
  return (
    <div className="px-4 py-3 transition-colors hover:bg-[var(--color-surface-hover)]">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
        <div
          className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--color-background)] text-[var(--color-foreground-subtle)]"
          aria-hidden="true"
        >
          <WandSparkles className="size-4" strokeWidth={1.8} />
        </div>

        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          className="min-w-0 text-left cursor-default"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
              {skill.name}
            </span>
          </div>
          <div className="mt-0.5 truncate text-ui-sm text-[var(--color-foreground-subtle)]">
            {skill.description || t("skillsSettings.noDescription")}
          </div>
        </button>

        {showToggle ? (
          <Toggle
            checked={skill.enabled}
            label={skill.name}
            onChange={onSetEnabled}
          />
        ) : null}
      </div>

      {expanded ? (
        <dl className="mt-3 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-ui-sm">
          <dt className="text-[var(--color-foreground-subtle)]">
            {t("skillsSettings.detail.scope")}
          </dt>
          <dd className="text-[var(--color-foreground)]">
            {scopeLabel(skill.scope, workspaceName)}
          </dd>
          <dt className="text-[var(--color-foreground-subtle)]">
            {t("skillsSettings.detail.status")}
          </dt>
          <dd className="text-[var(--color-foreground)]">
            {skill.enabled
              ? t("skillsSettings.detail.enabled")
              : t("skillsSettings.detail.disabled")}
          </dd>
          <dt className="text-[var(--color-foreground-subtle)]">
            {t("skillsSettings.detail.path")}
          </dt>
          <dd className="break-all font-mono text-[var(--color-foreground-subtle)]">
            {skill.path}
          </dd>
          {skill.metadata?.version ? (
            <>
              <dt className="text-[var(--color-foreground-subtle)]">
                {t("skillsSettings.detail.version")}
              </dt>
              <dd className="text-[var(--color-foreground)]">
                {skill.metadata.version}
              </dd>
            </>
          ) : null}
          {skill.metadata?.slug ? (
            <>
              <dt className="text-[var(--color-foreground-subtle)]">
                {t("skillsSettings.detail.slug")}
              </dt>
              <dd className="text-[var(--color-foreground)]">
                {skill.metadata.slug}
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}

/** 诊断条目（ZCode `:761-791`）：severity 色 + 错误码 i18n + 服务端原文。 */
function DiagnosticItem({ diagnostic }: { diagnostic: SkillDiagnostic }) {
  const severityClass =
    diagnostic.severity === "error"
      ? "text-[var(--color-destructive)]"
      : "text-amber-500";
  // 错误码走 i18n（13 个码已注册）；未来新增码缺文案时退回原始 code，
  // 不显示空字符串。
  const codeLabelId =
    `skillsSettings.diagnostics.code.${diagnostic.code}` as MessageId;
  const codeLabel = t(codeLabelId);
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "shrink-0 text-ui-xs font-semibold uppercase tracking-wide",
            severityClass,
          )}
        >
          {diagnostic.severity}
        </span>
        <span className="truncate text-[var(--color-foreground)]">
          {codeLabel}
        </span>
        {diagnostic.skillName ? (
          <span className="text-[var(--color-foreground-subtle)]">
            · {diagnostic.skillName}
          </span>
        ) : null}
      </div>
      <div className="mt-0.5 break-words text-[var(--color-foreground-subtle)]">
        {diagnostic.message}
      </div>
      {diagnostic.path ? (
        <div className="mt-0.5 break-all font-mono text-ui-xs text-[var(--color-foreground-subtle)]">
          {diagnostic.path}
        </div>
      ) : null}
    </li>
  );
}

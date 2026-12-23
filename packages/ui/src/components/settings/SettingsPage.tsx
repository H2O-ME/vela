import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowLeft,
  Bot,
  Boxes,
  Palette,
  Plug,
  Search,
  SlidersHorizontal,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import { cn } from "../../lib/cn.js";
import { useOverlayFocus } from "../../lib/useOverlayFocus.js";
import {
  isPrimaryModifier,
  isShortcutEventNoise,
  matchesShortcut,
} from "../../lib/keyboardShortcuts.js";
import { t, type MessageId } from "../../i18n/messages.js";
import { WindowControls } from "../WindowControls.js";
import { VelaLogoBadge } from "../VelaLogo.js";
import { Button } from "../ui/button.js";
import { ConfirmDialog } from "../ui/prompt-dialog.js";
import { SettingsSearch } from "./SettingsSearch.js";
import type { SettingsSectionId } from "../../lib/settingsPreferences.js";
import {
  readLastSettingsSection,
  writeLastSettingsSection,
} from "../../lib/settingsPreferences.js";
import { GeneralSettingsSection } from "./GeneralSettingsSection.js";
import { AppearanceSettingsSection } from "./AppearanceSettingsSection.js";
import { ArchivesSettingsSection } from "./ArchivesSettingsSection.js";
import { ModelSettingsSection } from "./ModelSettingsSection.js";
import { McpSettingsSection } from "./McpSettingsSection.js";
import { SkillsSettingsSection } from "./SkillsSettingsSection.js";
import { SubagentsSettingsSection } from "./SubagentsSettingsSection.js";

type SectionGroupId = "basics" | "agentCapabilities" | "dataAndStats";

/**
 * 分区与分组照 ZCode `settingsPageConfig.ts` 的 `BASE_SETTINGS_SECTION_GROUPS`：
 * - 基础设置：常规 → 外观 → 模型服务；
 * - Agent 能力：子智能体 → MCP → 技能（ZCode 中 subagents 排在 mcp/skill 之前）；
 * - 数据与统计：归档管理。
 * ZCode 还有浏览器/记忆/插件/钩子等分区，Vela 无对应服务面，不放空入口（见偏离清单）。
 */
const SECTION_GROUPS: Array<{
  id: SectionGroupId;
  labelId: MessageId;
  sections: Array<{
    id: SettingsSectionId;
    labelId: MessageId;
    icon: LucideIcon;
  }>;
}> = [
  {
    id: "basics",
    labelId: "settings.sidebar.group.basics",
    sections: [
      { id: "general", labelId: "settings.systemTitle", icon: SlidersHorizontal },
      { id: "appearance", labelId: "settings.appearanceTitle", icon: Palette },
      { id: "modelProvider", labelId: "settings.modelProviderTitle", icon: Boxes },
    ],
  },
  {
    id: "agentCapabilities",
    labelId: "settings.sidebar.group.agentCapabilities",
    sections: [
      { id: "subagents", labelId: "settings.subagentsTitle", icon: Bot },
      { id: "mcp", labelId: "settings.mcpTitle", icon: Plug },
      { id: "skills", labelId: "settings.skillsTitle", icon: WandSparkles },
    ],
  },
  {
    id: "dataAndStats",
    labelId: "settings.sidebar.group.dataAndStats",
    sections: [
      { id: "archives", labelId: "settings.archivesTitle", icon: Archive },
    ],
  },
];

const SECTIONS = SECTION_GROUPS.flatMap((group) => group.sections);

/**
 * 整页设置。
 *
 * 布局照 ZCode `SettingsPage`：左侧 268px 导航（返回工作区、搜索、分组），
 * 右侧独立面板承载内容；窗口根底色沿用 `background-win-alt`，
 * 面板用 `bg-background + 0.5px 边框 + 平台圆角`，与工作区是同一套 frame 语言。
 *
 * 分区只保留 Vela 真实具备的能力：常规（版本/平台/数据目录）、外观（主题）、
 * 模型设置（供应商与模型 CRUD）、MCP（服务器配置与连接状态）、归档管理。
 * ZCode 的账号、套餐、插件等分区没有对应服务，不放空入口。
 */
export function SettingsPage({
  onBack,
  initialSection,
  open = true,
}: {
  open?: boolean;
  onBack(): void;
  /**
   * 命令中心「技能 / MCP 服务器」快捷入口的落点（ZCode
   * `pendingSettingsPluginIntent` 同职责）。缺省沿用上次停留的分区。
   */
  initialSection?: SettingsSectionId;
}) {
  // 分区记忆照 ZCode `writeLastSettingsSectionPreference`：首挂载即写，
  // 下次打开设置页回到上次停留的分区。
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    initialSection ?? readLastSettingsSection,
  );
  const [searchOpen, setSearchOpen] = useState(false);
  /**
   * 搜索定位目标（照 ZCode `searchTarget`）：搜索选中具体设置项后，切分区并把目标行
   * 滚进视野、闪一次 1.2s 高亮。nonce 保证同行重复定位也重播；分区手动切换清除。
   */
  const [searchTarget, setSearchTarget] = useState<{
    section: SettingsSectionId;
    settingId: string;
    nonce: number;
  } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useOverlayFocus(dialogRef, open);
  const navRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  // dirty 出口确认（ZCode OffPeakEditView handleBack 同交互）：表单脏时
  // 分区切换 / 返回工作区必须先过「丢弃」确认，条件渲染卸载会静默丢草稿。
  const [sectionDirty, setSectionDirty] = useState(false);
  const [pendingSection, setPendingSection] =
    useState<SettingsSectionId | null>(null);
  const [pendingBack, setPendingBack] = useState(false);

  function changeSection(section: SettingsSectionId): void {
    if (section === activeSection) return;
    if (sectionDirty) {
      setPendingSection(section);
      return;
    }
    setActiveSection(section);
    setSectionDirty(false);
    setSearchTarget(null);
    writeLastSettingsSection(section);
  }

  function requestBack(): void {
    if (sectionDirty) {
      setPendingBack(true);
      return;
    }
    onBack();
  }

  function discardAndContinue(): void {
    setSectionDirty(false);
    if (pendingSection !== null) {
      setActiveSection(pendingSection);
      writeLastSettingsSection(pendingSection);
      setPendingSection(null);
    }
    if (pendingBack) {
      setPendingBack(false);
      onBack();
    }
  }

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isShortcutEventNoise(event)) return;
      if (!(event.target instanceof Element) || event.target.closest('[role="dialog"], [role="menu"]') !== dialogRef.current) return;
      if (
        isPrimaryModifier(event) &&
        !event.shiftKey &&
        !event.altKey &&
        matchesShortcut(event, "KeyK")
      ) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // 切换分区后重置滚动位置。具体搜索结果会在下一帧定位。
  useEffect(() => { contentRef.current?.scrollTo(0, 0); }, [activeSection]);

  // 搜索定位：目标分区内容挂载后把目标行滚进视野并让行闪一次（rAF 等挂载完成）。
  useEffect(() => {
      if (!open || !searchTarget || searchTarget.section !== activeSection) return;
    const frame = window.requestAnimationFrame(() => {
      const root = contentRef.current;
      const row = root?.querySelector<HTMLElement>(
        `[data-settings-row="${CSS.escape(searchTarget.settingId)}"]`,
      );
      const target = row ?? root?.querySelector("h2");
      target?.scrollIntoView({ block: "center" });
      target?.focus({ preventScroll: true });
    });
    // 照 ZCode `useSettingsSearchTarget`：高亮 2 秒后过期，不常驻。
    const timer = window.setTimeout(() => {
      setSearchTarget((current) => (current === searchTarget ? null : current));
    }, 2000);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [activeSection, searchTarget]);

  // 切换分区后把导航项滚进可见区域；导航项少时不会触发。
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || nav.scrollHeight <= nav.clientHeight) return;
    nav
      .querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeSection]);

  const active =
    SECTIONS.find((section) => section.id === activeSection) ?? SECTIONS[0];
  // 根节点标 role=dialog：让 composer 的 Esc 停止与工具栏快捷键门控识别这
  // 是覆盖层。ZCode 设置是独立 tab；Vela 是整页覆盖，没有 role 时键盘事件
  // 会穿透到被遮住的会话。
  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      inert={!open}
      role="dialog"
      aria-modal="true"
      aria-label={t("settings.title")}
      className="fixed inset-0 z-50 grid h-full w-full grid-cols-[68px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden bg-background-win-alt outline-none lg:grid-cols-[268px_minmax(0,1fr)]"
    >
      {/* 标题栏徽标照 ZCode `WindowsTopLeftLogo`：left-1 top-1 ml-px px-3 + size-5，
          中心落在窗口左缘 27px，与主侧栏徽标同一位置；设置页无收起动作，仅作静态标记。 */}
      <div className="absolute left-1 top-1 z-20 mt-px ml-px flex h-12 items-center px-3 app-drag">
        <span
          role="img"
          aria-label="Vela"
          className="pointer-events-none flex size-5 items-center justify-center select-none"
        >
          <VelaLogoBadge />
        </span>
      </div>

      {/* ZCode 的窗控容器带 px-2：图标组离窗口右沿约 20px，
          不是紧贴 6px 外沿。少了这段留白，关闭按钮会显得被边框挤住。 */}
      <div className="absolute right-1.5 top-1.5 z-30 flex h-12 items-center gap-0.5 px-2 app-no-drag">
        <WindowControls />
      </div>

      <aside className="min-w-0">
        <div className="flex h-full flex-col">
          <div className="h-12 flex-none app-drag" />
          <div className="px-2 py-3">
            <Button
              variant="ghost"
              size="md"
              aria-label={t("workspace.backToWorkspace")}
              title={t("workspace.backToWorkspace")}
              onClick={requestBack}
              className="m-1 h-8 w-[calc(100%-0.5rem)] justify-start gap-2 rounded-xl bg-surface px-1.5 text-foreground-subtle hover:bg-surface-hover hover:text-foreground max-lg:size-10 max-lg:justify-center max-lg:px-0"
            >
              <ArrowLeft className="size-4" strokeWidth={1.8} />
              <span className="hidden min-w-0 truncate text-ui-base lg:block">
                {t("workspace.backToWorkspace")}
              </span>
            </Button>
          </div>

          <div className="px-3 pb-3">
            <Button
              variant="secondary"
              size="md"
              aria-label={t("settings.search.title")}
              title={t("settings.search.title")}
              onClick={() => setSearchOpen(true)}
              className="h-9 w-full gap-2 bg-input text-foreground-subtle lg:justify-start"
            >
              <Search className="size-4 shrink-0" strokeWidth={1.8} />
              <span className="hidden min-w-0 truncate text-ui-caption lg:block">{t("settings.search.title")}</span>
              <kbd className="ml-auto hidden rounded-sm bg-surface px-1.5 py-0.5 font-sans text-ui-sm lg:block">
                {window.vela?.platform === "darwin" ? "⌘K" : "Ctrl+K"}
              </kbd>
            </Button>
          </div>

          <nav
            ref={navRef}
            aria-label={t("settings.navLabel")}
            className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
          >
            <div className="space-y-4">
              {SECTION_GROUPS.map((group) => (
                <div
                  key={group.id}
                  className="space-y-1"
                  role="group"
                  aria-labelledby={`settings-group-${group.id}`}
                >
                  <div
                    id={`settings-group-${group.id}`}
                    className="px-2.5 pb-1 text-ui-sm font-medium text-foreground-subtle max-lg:sr-only"
                  >
                    {t(group.labelId)}
                  </div>
                  {group.sections.map((section) => {
                    const isActive = section.id === activeSection;
                    const Icon = section.icon;
                    const label = t(section.labelId);
                    return (
                      <button
                        key={section.id}
                        type="button"
                        data-settings-section-nav={section.id}
                        aria-current={isActive ? "page" : undefined}
                        aria-label={label}
                        title={label}
                        onClick={() => changeSection(section.id)}
                        className={cn(
                          "flex h-8 w-full items-center gap-2 rounded-xl px-2.5 text-left text-foreground transition-colors",
                          "max-lg:mx-auto max-lg:size-10 max-lg:justify-center max-lg:px-0",
                          isActive ? "bg-surface-hover" : "hover:bg-surface-hover",
                        )}
                      >
                        <span className="flex size-4 shrink-0 items-center justify-center">
                          <Icon className="size-4" strokeWidth={1.8} />
                        </span>
                        <span className="hidden min-w-0 flex-1 truncate text-ui-base lg:block">{label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </nav>
        </div>
      </aside>

      <section className="flex min-h-0 flex-col pr-[var(--workspace-outer-gap)] pb-[var(--workspace-outer-gap)]">
        {/* Windows/Linux 顶部拖拽留白：与工作区 6px 外沿一致。 */}
        <div className="h-[var(--workspace-outer-gap)] flex-none app-drag" />
        <div className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--workspace-panel-radius)] border border-border bg-background">
          {/* 与 ZCode 一样，拖拽条必须给窗控按钮让位：整宽 app-drag 会覆盖
              下方的按钮，真实鼠标点击会被 OS 当成拖动窗口吞掉。
              三个 28px 按钮 + 2×2px 间距 + 容器 px-2 = 104px。 */}
          <div
            className="mr-[104px] h-12 flex-none app-drag [@media(max-height:640px)]:h-10"
            aria-hidden="true"
          />
          <main ref={contentRef} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
            <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-4 pb-8 pt-0 lg:px-8 lg:pb-10">
              <h2 tabIndex={-1} className="text-ui-settings-title font-semibold tracking-tight text-foreground lg:text-ui-settings-title-lg">
                {active ? t(active.labelId) : null}
              </h2>
              <div key={activeSection} className="min-w-0 space-y-8">
                {activeSection === "modelProvider" ? (
                  <ModelSettingsSection
                    onDirtyChange={setSectionDirty}
                    highlightedSettingId={searchTarget?.section === "modelProvider" ? searchTarget.settingId : null}
                    searchNonce={searchTarget?.nonce}
                  />
                ) : null}
                {activeSection === "general" ? (
                  <GeneralSettingsSection
                    highlightedSettingId={
                      searchTarget?.section === "general" ? searchTarget.settingId : null
                    }
                  />
                ) : null}
                {activeSection === "appearance" ? (
                  <AppearanceSettingsSection
                    highlightedSettingId={
                      searchTarget?.section === "appearance" ? searchTarget.settingId : null
                    }
                  />
                ) : null}
                {activeSection === "mcp" ? (
                  <McpSettingsSection
                    highlightedSettingId={
                      searchTarget?.section === "mcp" ? searchTarget.settingId : null
                    }
                  />
                ) : null}
                {activeSection === "skills" ? <SkillsSettingsSection /> : null}
                {activeSection === "subagents" ? (
                  <SubagentsSettingsSection />
                ) : null}
                {activeSection === "archives" ? (
                  <ArchivesSettingsSection />
                ) : null}
              </div>
            </div>
          </main>
        </div>
      </section>

      <SettingsSearch
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelect={(section, settingId) => {
          changeSection(section);
          // 搜索定位（照 ZCode searchTarget）：切分区后把目标行滚进视野，
          // 行闪由 searchTarget 派生（见下方 useEffect 同步高亮）。下一帧执行，
          // 等分区内容挂载完。
          if (settingId) {
            setSearchTarget({ section, settingId, nonce: Date.now() });
          }
        }}
      />

      <ConfirmDialog
        open={pendingSection !== null || pendingBack}
        titleId="settings.discard.title"
        title={t("settings.discard.title")}
        description={t("settings.discard.description")}
        confirmLabel={t("settings.discard.confirm")}
        destructive
        onConfirm={discardAndContinue}
        onCancel={() => {
          setPendingSection(null);
          setPendingBack(false);
        }}
      />
    </div>
  );
}

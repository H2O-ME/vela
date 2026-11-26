import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Boxes, Palette, Search, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { t, type MessageId } from "../../i18n/messages.js";
import { VelaLogoBadge } from "../VelaLogo.js";
import { WindowControls } from "../WindowControls.js";
import { Button } from "../ui/button.js";
import { SettingsSearch, type SettingsSectionId } from "./SettingsSearch.js";
import { GeneralSettingsSection } from "./GeneralSettingsSection.js";
import { AppearanceSettingsSection } from "./AppearanceSettingsSection.js";
import { ModelSettingsSection } from "./ModelSettingsSection.js";

const SECTIONS: Array<{ id: SettingsSectionId; labelId: MessageId; icon: LucideIcon }> = [
  { id: "general", labelId: "settings.systemTitle", icon: SlidersHorizontal },
  { id: "appearance", labelId: "settings.appearanceTitle", icon: Palette },
  { id: "modelProvider", labelId: "settings.modelProviderTitle", icon: Boxes },
];

/**
 * 整页设置。
 *
 * 布局照 ZCode `SettingsPage`：左侧 268px 导航（返回工作区、搜索、分组），
 * 右侧独立面板承载内容；窗口根底色沿用 `background-win-alt`，
 * 面板用 `bg-background + 0.5px 边框 + 平台圆角`，与工作区是同一套 frame 语言。
 *
 * 分区只保留 Vela 真实具备的能力：常规（版本/平台/数据目录）、外观（主题）、
 * 模型设置（供应商与模型 CRUD）。ZCode 的账号、套餐、MCP、插件等分区没有
 * 对应服务，不放空入口。
 */
export function SettingsPage({ onBack }: { onBack(): void }) {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>("general");
  const [searchOpen, setSearchOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
        if (event.key.toLowerCase() === "k") {
          event.preventDefault();
          setSearchOpen(true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 切换分区后把导航项滚进可见区域；导航项少时不会触发。
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || nav.scrollHeight <= nav.clientHeight) return;
    nav.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [activeSection]);

  const active = SECTIONS.find((section) => section.id === activeSection) ?? SECTIONS[0];
  return (
    <div className="fixed inset-0 z-50 grid h-full w-full grid-cols-[268px_minmax(0,1fr)] overflow-hidden bg-[var(--color-background-win-alt)]">
      <div className="absolute right-1.5 top-1.5 z-30 flex h-12 items-center gap-0.5 app-no-drag">
        <WindowControls />
      </div>

      <aside className="min-w-0">
        <div className="flex h-full flex-col">
          <div className="relative h-12 flex-none app-drag">
            <span className="pointer-events-none absolute left-3 top-0 flex h-12 items-center">
              <VelaLogoBadge />
            </span>
          </div>

          <div className="px-2 pb-3 pt-3">
            <Button
              variant="ghost"
              size="md"
              aria-label={t("workspace.backToWorkspace")}
              title={t("workspace.backToWorkspace")}
              onClick={onBack}
              className="mx-1 w-[calc(100%-0.5rem)] justify-start gap-2 rounded-xl bg-[var(--color-surface)] px-1.5 text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
            >
              <ArrowLeft className="size-4" strokeWidth={1.8} />
              <span className="min-w-0 truncate text-ui-base">
                {t("workspace.backToWorkspace")}
              </span>
            </Button>
          </div>

          <div className="px-3 pb-3">
            <Button
              variant="secondary"
              size="md"
              aria-label={t("settings.search.title")}
              onClick={() => setSearchOpen(true)}
              className="w-full justify-start gap-2 border-[var(--color-border)] bg-transparent text-[var(--color-foreground-subtle)]"
            >
              <Search className="size-4 shrink-0" strokeWidth={1.8} />
              <span className="min-w-0 truncate text-ui-base">{t("settings.search.title")}</span>
            </Button>
          </div>

          <nav
            ref={navRef}
            aria-label={t("settings.navLabel")}
            className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
          >
            <div className="space-y-4">
              <div className="space-y-1" role="group" aria-labelledby="settings-group-basics">
                <div
                  id="settings-group-basics"
                  className="px-2.5 pb-1 text-ui-sm font-medium text-[var(--color-foreground-subtle)]"
                >
                  {t("settings.sidebar.group.basics")}
                </div>
                {SECTIONS.map((section) => {
                  const isActive = section.id === activeSection;
                  const Icon = section.icon;
                  const label = t(section.labelId);
                  return (
                    <button
                      key={section.id}
                      type="button"
                      aria-current={isActive ? "page" : undefined}
                      aria-label={label}
                      onClick={() => setActiveSection(section.id)}
                      className={cn(
                        "flex h-8 w-full items-center gap-2 rounded-xl px-2.5 text-left transition-colors",
                        isActive
                          ? "bg-[var(--color-surface-hover)] text-[var(--color-foreground)]"
                          : "text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]",
                      )}
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        <Icon className="size-4" strokeWidth={1.8} />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-ui-base">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </nav>
        </div>
      </aside>

      <section className="flex min-h-0 flex-col pr-[var(--workspace-outer-gap)] pb-[var(--workspace-outer-gap)]">
        {/* Windows/Linux 顶部拖拽留白：与工作区 6px 外沿一致。 */}
        <div className="h-[var(--workspace-outer-gap)] flex-none app-drag" />
        <div className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--workspace-panel-radius)] border-[0.5px] border-[var(--color-border)] bg-[var(--color-background)] shadow-xs">
          <div className="h-12 flex-none app-drag" aria-hidden="true" />
          <main className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
            <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-4 pb-10 pt-0 lg:px-8">
              <h2 className="text-ui-settings-title font-semibold tracking-tight text-[var(--color-foreground)] lg:text-ui-settings-title-lg">
                {active ? t(active.labelId) : null}
              </h2>

              {activeSection === "general" ? <GeneralSettingsSection /> : null}
              {activeSection === "appearance" ? <AppearanceSettingsSection /> : null}
              {activeSection === "modelProvider" ? <ModelSettingsSection /> : null}
            </div>
          </main>
        </div>
      </section>

      <SettingsSearch
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelect={(section) => setActiveSection(section)}
      />
    </div>
  );
}

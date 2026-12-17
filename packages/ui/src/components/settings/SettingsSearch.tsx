import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useOverlayFocus } from "../../lib/useOverlayFocus.js";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { cn } from "../../lib/cn.js";
import { usePresence } from "../../lib/usePresence.js";
import { t } from "../../i18n/messages.js";

import type { SettingsSectionId } from "../../lib/settingsPreferences.js";

interface SearchEntry {
  id: string;
  section: SettingsSectionId;
  label: string;
  sectionLabel: string;
  keywords: string;
  /** 分区入口本身：右侧标「设置分类」，避免两列都显示同一个分区名。 */
  isSection: boolean;
}

/**
 * 设置搜索面板。
 *
 * 交互照 ZCode `SettingsSearch`：点搜索按钮打开浮层、输入即过滤、结果按
 * 「设置项 + 所属分区」两列展示、Esc 关闭。ZCode 用 Dialog + Command 原语，
 * Vela 没有这两个原语，用 portal + 受控输入实现同样的行为。
 *
 * 条目是静态索引：Vela 的设置项还少，等分区继续增长时再像 ZCode 那样
 * 把 `settingsSearchIndex.ts` 独立出去。
 */
export function SettingsSearch({
  open,
  onClose,
  onSelect,
}: {
  open: boolean;
  onClose(): void;
  /**
   * 选中结果：切分区并定位到具体设置项（照 ZCode `navigateToSettingsSection`
   * + `searchTarget`）。分区入口本身 settingId 缺席，只切分区不定位。
   */
  onSelect(section: SettingsSectionId, settingId?: string): void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  useOverlayFocus(dialogRef, open);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // 与 ZCode Dialog 一致：关闭时保留 150ms 播退出动画，再卸载。
  const { mounted, exiting } = usePresence(open, 150);

  const entries = useMemo<SearchEntry[]>(() => {
    const sectionLabel = (section: SettingsSectionId): string =>
      section === "general"
        ? t("settings.systemTitle")
        : section === "appearance"
          ? t("settings.appearanceTitle")
          : section === "archives"
            ? t("settings.archivesTitle")
            : section === "mcp"
              ? t("settings.mcpTitle")
              : t("settings.modelProviderTitle");
    const items: Array<{
      id: string;
      section: SettingsSectionId;
      label: string;
      keywords: string;
      isSection?: boolean;
    }> = [
      {
        id: "general",
        section: "general",
        label: t("settings.systemTitle"),
        keywords:
          "general 常规 通用 版本 version 平台 platform 数据目录 data directory",
        isSection: true,
      },
      {
        id: "appearance",
        section: "appearance",
        label: t("settings.appearanceTitle"),
        keywords: "appearance theme 外观 主题 浅色 light 深色 dark 系统 system",
        isSection: true,
      },
      {
        id: "modelProvider",
        section: "modelProvider",
        label: t("settings.modelProviderTitle"),
        keywords: "model provider 模型 供应商 provider api",
        isSection: true,
      },
      {
        id: "mcp",
        section: "mcp",
        label: t("settings.mcpTitle"),
        keywords: "mcp server 服务器 工具 tools stdio http sse 连接 connection",
        isSection: true,
      },
      {
        id: "mcp-add",
        section: "mcp",
        label: t("mcpSettings.add"),
        keywords: "add server 添加 服务器 mcp",
      },
      {
        id: "mcp-env",
        section: "mcp",
        label: t("mcpSettings.env"),
        keywords: "environment variables 环境变量 env mcp",
      },
      {
        id: "mcp-headers",
        section: "mcp",
        label: t("mcpSettings.headers"),
        keywords: "http headers 请求头 header mcp",
      },
      {
        id: "skills",
        section: "skills",
        label: t("settings.skillsTitle"),
        keywords: "skills skill 技能 SKILL.md $ slash 命令 agent",
        isSection: true,
      },
      {
        id: "subagents",
        section: "subagents",
        label: t("settings.subagentsTitle"),
        keywords:
          "subagent subagents agent 子智能体 子代理 自定义 agent .zcode/agents markdown profile",
        isSection: true,
      },
      {
        id: "archives",
        section: "archives",
        label: t("settings.archivesTitle"),
        keywords: "archives archive 归档 已归档 取消归档 unarchive",
        isSection: true,
      },
      {
        id: "provider-add",
        section: "modelProvider",
        label: t("settings.modelProvider.add"),
        keywords: "add provider 添加 供应商 新建",
      },
      {
        id: "provider-base-url",
        section: "modelProvider",
        label: t("settings.modelProvider.baseUrl"),
        keywords: "base url endpoint 地址 接口",
      },
      {
        id: "provider-api-format",
        section: "modelProvider",
        label: t("settings.modelProvider.apiFormat"),
        keywords: "api format 格式 chat completions anthropic messages",
      },
      {
        id: "provider-api-key",
        section: "modelProvider",
        label: t("settings.modelProvider.apiKey"),
        keywords: "api key 密钥 凭证 credential",
      },
      {
        id: "provider-models",
        section: "modelProvider",
        label: t("settings.modelProvider.models"),
        keywords: "models 模型列表 model id context window 上下文窗口",
      },
      {
        id: "appearance-theme",
        section: "appearance",
        label: t("settings.themeMode"),
        keywords: "theme mode 界面主题 浅色 深色 跟随系统",
      },
      {
        id: "appearance-font-size",
        section: "appearance",
        label: t("settings.uiFontSize"),
        keywords: "ui font size 界面字号 文字大小",
      },
      {
        id: "general-data-dir",
        section: "general",
        label: t("settings.about.dataDir"),
        keywords: "data dir directory 数据目录 存储位置",
      },
      ...(window.vela?.platform === "win32" ? [{
        id: "general-approval-alerts",
        section: "general" as const,
        label: t("approval.notifications.title"),
        keywords: "审批 通知 Windows notification",
      }] : []),
    ];
    return items.map((item) => ({
      ...item,
      isSection: item.isSection ?? false,
      sectionLabel: sectionLabel(item.section),
    }));
  }, []);

  const results = useMemo(() => {
    const normalized = query.normalize("NFKC").trim().toLowerCase();
    if (!normalized) return entries;
    const tokens = normalized.split(/\s+/).filter(Boolean);
    return entries.filter((entry) => {
      const haystack = `${entry.label} ${entry.keywords}`
        .normalize("NFKC")
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [entries, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
  }, [open]);

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, listId, open, results]);

  useEffect(() => {
    setActiveIndex((index) =>
      results.length === 0 ? 0 : Math.min(index, results.length - 1),
    );
  }, [results.length]);

  // 与 ZCode Dialog 一致：Escape 是浮层级快捷键，不依赖输入框保持焦点。
  // 有查询时先清空、再按才关（ZCode Command 的 Escape 分层语义）；
  // 输入框内的 Escape 同样先清查询（下方 input onKeyDown 复用同一分层）。
  const handleEscape = (): void => {
    if (query.length > 0) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    onClose();
  };

  if (!mounted) return null;

  const select = (entry: SearchEntry | undefined): void => {
    if (!entry) return;
    onSelect(entry.section, entry.isSection ? undefined : entry.id);
    onClose();
  };

  return createPortal(
    <div
      className={cn(
        "fixed inset-0 z-[80] flex items-start justify-center bg-[var(--color-overlay)] p-4 pt-[15vh] duration-150",
        exiting
          ? "pointer-events-none animate-out fade-out-0 fill-mode-forwards"
          : "animate-in fade-in-0",
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        inert={exiting}
        role="dialog"
        aria-modal="true"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) handleEscape();
        }}
        aria-label={t("settings.search.title")}
        className={cn(
          "flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-[var(--shadow-menu)] duration-150",
          exiting
            ? "animate-out fade-out-0 zoom-out-95 fill-mode-forwards"
            : "animate-in fade-in-0 zoom-in-95 slide-in-from-top-2",
        )}
      >
        <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-3">
          <Search className="size-4 shrink-0 text-[var(--color-foreground-subtlest)]" />
          <input
            ref={inputRef}
            data-autofocus=""
            role="combobox"
            aria-controls={listId}
            aria-expanded={open}
            aria-activedescendant={results[activeIndex] ? `${listId}-${activeIndex}` : undefined}
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(0, Math.min(index + 1, results.length - 1)));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(index - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                select(results[activeIndex]);
              }
            }}
            aria-label={t("settings.search.title")}
            placeholder={t("vela.settings.search.placeholder")}
            className="h-11 min-w-0 flex-1 bg-transparent text-ui-base text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtlest)]"
          />
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={onClose}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)]"
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div id={listId} role="listbox" aria-label={t("settings.search.results")} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {results.length === 0 ? (
            <p className="px-2 py-6 text-center text-ui-base text-[var(--color-foreground-subtlest)]">
              {t("settings.search.empty")}
            </p>
          ) : (
            results.map((entry, index) => (
              <button
                key={entry.id}
                role="option"
                id={`${listId}-${index}`}
                aria-selected={index === activeIndex}
                tabIndex={-1}
                type="button"
                onMouseMove={() => setActiveIndex(index)}
                onClick={() => select(entry)}
                className={cn(
                  "flex min-h-9 w-full items-center gap-3 rounded-lg px-2.5 py-1 text-left transition-colors duration-100",
                  index === activeIndex
                    ? "bg-selected font-medium text-selected-foreground"
                    : "text-foreground hover:bg-menu-hover",
                )}
              >
                <span className="min-w-0 flex-1 truncate text-ui-base">
                  {entry.label}
                </span>
                <span className="shrink-0 text-ui-xs text-[var(--color-foreground-subtlest)]">
                  {entry.isSection
                    ? t("settings.search.section")
                    : entry.sectionLabel}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

import type { ReactNode } from "react";
import { ChevronDown, MessageSquare, Trash2 } from "lucide-react";
import type { Session } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { formatSidebarRelativeTime } from "../lib/sidebarTimeline.js";
import {
  FileDisplayIcon,
  resolveFileDisplayDescriptor,
} from "../lib/fileDisplay.js";
import { t } from "../i18n/messages.js";
import { HighlightedMatchText } from "./HighlightedMatchText.js";
import {
  COMMAND_CENTER_ICON_BY_KIND,
  type CommandCenterCommand,
} from "./commandCenterCommands.js";
import { scopeToPrefix } from "./commandCenterSearch.js";
import type { CommandCenterSearchHistoryEntry } from "./commandCenterSearchHistory.js";

/**
 * 命令中心的行级展示组件（照 ZCode `CommandCenterDialog` 内联的行渲染：
 * `CommandResultRow` / `SessionResultRow` / `FileResultRow` 与
 * `CommandCenterSearchHistory`）。
 *
 * 拆出来只为守住 600 行上限；语义与 ZCode 同名块一一对应。
 */

export function sessionTitle(session: Session): string {
  return session.titleSource === "default" || !session.title
    ? t("taskList.untitled")
    : session.title;
}

export function ScopeButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-ui-base font-medium leading-none transition-colors",
        active
          ? "border-[var(--color-border)] bg-[var(--color-selected)] text-[var(--color-foreground)]"
          : "border-transparent text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]",
      )}
    >
      {children}
      <span>{label}</span>
    </button>
  );
}

export function CommandResultRow({
  command,
  title,
  query,
}: {
  command: CommandCenterCommand;
  title: string;
  query: string;
}) {
  const Icon = COMMAND_CENTER_ICON_BY_KIND[command.icon];
  return (
    <>
      <Icon className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]" />
      <span className="min-w-0 flex-1 truncate">
        <HighlightedMatchText text={title} query={query} />
      </span>
      {command.shortcut ? (
        <span className="inline-flex h-4 min-w-7 shrink-0 items-center justify-center rounded-sm bg-[var(--color-surface)] px-1 font-sans text-ui-base leading-none text-[var(--color-foreground-subtle)]">
          {command.shortcut}
        </span>
      ) : null}
    </>
  );
}

export function SessionResultRow({
  session,
  query,
  projectName,
}: {
  session: Session;
  query: string;
  projectName: string;
}) {
  return (
    <>
      <MessageSquare className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]" />
      <span className="min-w-0 flex-1 truncate">
        <HighlightedMatchText text={sessionTitle(session)} query={query} />
      </span>
      {projectName ? (
        <span className="max-w-[45%] shrink-0 truncate font-sans text-ui-sm leading-none text-[var(--color-foreground-subtle)]">
          <HighlightedMatchText text={projectName} query={query} />
        </span>
      ) : null}
      <span className="max-w-12 shrink-0 truncate font-sans text-ui-sm tracking-normal text-[var(--color-foreground-subtlest)]">
        {formatSidebarRelativeTime(session.updatedAt)}
      </span>
    </>
  );
}

export function FileResultRow({
  relativePath,
  query,
  trailing,
}: {
  relativePath: string;
  query: string;
  trailing?: ReactNode;
}) {
  const descriptor = resolveFileDisplayDescriptor(relativePath);
  const slash = relativePath.lastIndexOf("/");
  const directory = slash === -1 ? "" : relativePath.slice(0, slash);
  return (
    <>
      <FileDisplayIcon
        src={descriptor.fileIconSrc}
        size={14}
        className="shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">
        <HighlightedMatchText text={descriptor.fileName} query={query} />
      </span>
      {directory ? (
        <span className="max-w-[45%] shrink-0 truncate font-sans text-ui-sm leading-none text-[var(--color-foreground-subtle)]">
          <HighlightedMatchText text={directory} query={query} />
        </span>
      ) : null}
      {trailing ? (
        <span className="shrink-0 font-sans text-ui-sm leading-none text-[var(--color-foreground-subtle)]">
          {trailing}
        </span>
      ) : null}
    </>
  );
}

/**
 * 搜索历史区（照 ZCode `CommandCenterSearchHistory`）：分区标题 + 历史 chip
 * + 清除 / 展开按钮。字号语义同 ZCode——标题 `text-ui-sm`、chip 主体
 * `text-ui-base`、chip 内 scope 前缀 `text-ui-xs`。
 */
export function SearchHistory({
  entries,
  expanded,
  onToggleExpanded,
  onPickEntry,
  onClear,
}: {
  entries: CommandCenterSearchHistoryEntry[];
  expanded: boolean;
  onToggleExpanded(): void;
  onPickEntry(entry: CommandCenterSearchHistoryEntry): void;
  onClear(): void;
}) {
  const canExpand = entries.length > 6;
  return (
    <>
      <div className="flex items-center gap-2 border-t border-[var(--color-border)] px-3 pt-2 text-ui-sm font-medium text-[var(--color-foreground-subtle)]">
        <span>{t("commandCenter.history")}</span>
        <button
          type="button"
          aria-label={t("commandCenter.clearHistory")}
          className="ml-auto inline-grid size-6 place-items-center rounded-md text-[var(--color-foreground-subtlest)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
          onClick={onClear}
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
      <div
        className={cn(
          "relative flex flex-wrap gap-1.5 overflow-hidden px-3 pb-2 pr-11 pt-1",
          expanded ? "" : "max-h-[34px]",
        )}
      >
        {entries.map((entry) => {
          const prefix = scopeToPrefix(entry.scope);
          return (
            <button
              key={`${entry.scope}:${entry.query}:${entry.updatedAt}`}
              type="button"
              className="inline-flex min-h-5 max-w-44 shrink-0 items-center gap-1 rounded-full border border-[var(--color-border)] px-2 py-0.5 leading-none text-ui-base text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
              onClick={() => onPickEntry(entry)}
            >
              {prefix ? (
                <span className="font-mono text-ui-xs text-[var(--color-accent)]">
                  {prefix}
                </span>
              ) : null}
              <span className="min-w-0 truncate">{entry.query}</span>
            </button>
          );
        })}
        {canExpand ? (
          <button
            type="button"
            aria-label={
              expanded
                ? t("commandCenter.collapseHistory")
                : t("commandCenter.expandHistory")
            }
            className="absolute right-3 top-1 inline-grid size-6 place-items-center rounded-md text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
            onClick={onToggleExpanded}
          >
            <ChevronDown
              className={cn(
                "size-3.5 transition-transform",
                expanded && "rotate-180",
              )}
            />
          </button>
        ) : null}
      </div>
    </>
  );
}

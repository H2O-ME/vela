import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useOverlayFocus } from "../lib/useOverlayFocus.js";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  File as FileIcon,
  List as ListIcon,
  MessagesSquare,
  Rocket,
  Search,
  X,
} from "lucide-react";
import type { Session, TurnFileChangeItem } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { usePresence } from "../lib/usePresence.js";
import { useVelaServices, useVelaStore } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import {
  COMMAND_CENTER_LIMITS,
  matchesCommand,
  matchesConversation,
  resolveQueryScope,
  scopeToPrefix,
  type CommandCenterScope,
} from "../commandCenter/commandCenterSearch.js";
import {
  clearCommandCenterSearchHistory,
  pushCommandCenterSearchHistory,
  readCommandCenterSearchHistory,
  type CommandCenterSearchHistoryEntry,
} from "../commandCenter/commandCenterSearchHistory.js";
import {
  COMMAND_CENTER_SECTION_ORDER,
  type CommandCenterCommand,
} from "../commandCenter/commandCenterCommands.js";
import {
  ScopeButton,
  SearchHistory,
  sessionTitle,
} from "../commandCenter/commandCenterRows.js";
import {
  buildCommandCenterGroups,
  type CommandCenterSectionId,
} from "../commandCenter/commandCenterGroups.js";

const FILE_SEARCH_DEBOUNCE_MS = 150;

/**
 * 命令中心（照 ZCode `command-center/CommandCenterDialog.tsx`）。
 *
 * 三件事：命令、任务、文件。`>` / `#` / `@` 前缀直接切范围，scope 标签页
 * 在没有前缀时生效；空查询时给「最近变更 / 最近任务 / 快捷入口」上下文区。
 *
 * 与 ZCode 的差异（都源于 Vela 没有对应基础设施，不是偷懒）：
 * - 没有 cmdk：键盘导航是仓内扁平索引实现（与侧栏搜索同一套），
 *   `shouldFilter=false` 的语义等价——过滤已由纯函数层完成。
 * - 会话搜索没有正文 snippet：ZCode 依赖 `taskIndexRepo.searchable_text`，
 *   Vela 没有该索引表，只按标题 + 项目名匹配。
 * - 文件搜索走 `fileService.searchWorkspaceFiles`（服务端全量索引），
 *   不是 ZCode 的 packed 列表客户端过滤——语义相同且更省内存。
 * - 没有跨工作区任务与「搜索命中定位」：Vela 单窗口单项目，`sessions`
 *   已是全部可见任务；时间线也没有 find-in-conversation。
 */
export function CommandCenterDialog({
  open,
  onOpenChange,
  commands,
  activeSessionId,
  latestChangedTurnId,
  onSelectSession,
  onOpenFilePreview,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  commands: CommandCenterCommand[];
  activeSessionId: string | null;
  /** 当前会话最后一个有文件变更的轮次 id（无变更时为 null）。 */
  latestChangedTurnId: string | null;
  onSelectSession(sessionId: string): void;
  onOpenFilePreview(relativePath: string): void;
}) {
  const { mounted, exiting } = usePresence(open, 150);
  const services = useVelaServices();
  const projects = useVelaStore((state) => state.projects);
  const sessions = useVelaStore((state) => state.sessions);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);

  const [rawQuery, setRawQuery] = useState("");
  const [manualScope, setManualScope] = useState<CommandCenterScope>("all");
  const [expandedSections, setExpandedSections] = useState<
    Set<CommandCenterSectionId>
  >(() => new Set());
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<
    CommandCenterSearchHistoryEntry[]
  >([]);
  const [filePaths, setFilePaths] = useState<string[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [recentChanges, setRecentChanges] = useState<TurnFileChangeItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  useOverlayFocus(dialogRef, open);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRequestSeq = useRef(0);

  const rootPath =
    projects.find((project) => project.id === activeProjectId)?.rootPath ?? null;
  // workspaceKey 照 ZCode：项目路径是唯一身份（Vela 没有 workspaceIdentity）。
  const workspaceKey = rootPath ?? "no-workspace";

  const resolved = useMemo(() => resolveQueryScope(rawQuery), [rawQuery]);
  const activeScope = resolved.explicitScope ? resolved.scope : manualScope;
  const searchQuery = resolved.query;
  const hasSearchQuery = searchQuery.trim().length > 0;
  const shouldShowFiles = activeScope === "all" || activeScope === "files";
  const shouldShowConversations =
    activeScope === "all" || activeScope === "conversations";
  const shouldShowCommands =
    activeScope === "all" || activeScope === "commands";

  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const projectNameOf = useCallback(
    (session: Session) => projectNames.get(session.projectId) ?? "",
    [projectNames],
  );

  // 打开时重置输入与展开态，并读回该 workspace 的搜索历史（ZCode 同 effect）。
  useEffect(() => {
    if (open) {
      setHistoryEntries(readCommandCenterSearchHistory(workspaceKey));
      return;
    }
    setRawQuery("");
    setManualScope("all");
    setExpandedSections(new Set());
    setHistoryExpanded(false);
    setActiveIndex(0);
  }, [open, workspaceKey]);

  useEffect(() => {
    setExpandedSections(new Set());
    setActiveIndex(0);
  }, [activeScope, searchQuery]);

  // 最近变更：只在打开且有会话时查一次明细（路径与行数不进快照）。
  useEffect(() => {
    if (!open || !activeSessionId || !latestChangedTurnId) {
      setRecentChanges([]);
      return;
    }
    let cancelled = false;
    void services.sessionService
      .fileChanges({ sessionId: activeSessionId, turnId: latestChangedTurnId })
      .then((items) => {
        if (!cancelled) setRecentChanges(items);
      })
      .catch(() => {
        if (!cancelled) setRecentChanges([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, latestChangedTurnId, open, services.sessionService]);

  // 文件搜索：服务端全量索引，按 query 打分；防抖 + 序号丢弃迟到响应。
  useEffect(() => {
    if (!open || !hasSearchQuery || !shouldShowFiles || !rootPath) {
      fileRequestSeq.current += 1;
      setFilePaths([]);
      setFilesError(null);
      setFilesLoading(false);
      return;
    }
    const seq = fileRequestSeq.current + 1;
    fileRequestSeq.current = seq;
    setFilesLoading(true);
    setFilesError(null);
    const timer = setTimeout(() => {
      void services.fileService
        .searchWorkspaceFiles({
          rootPath,
          query: searchQuery,
          limit: COMMAND_CENTER_LIMITS.file,
        })
        .then((result) => {
          if (fileRequestSeq.current !== seq) return;
          setFilePaths(result.files);
          setFilesLoading(false);
        })
        .catch((error: unknown) => {
          if (fileRequestSeq.current !== seq) return;
          setFilePaths([]);
          setFilesError(error instanceof Error ? error.message : String(error));
          setFilesLoading(false);
        });
    }, FILE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [
    hasSearchQuery,
    open,
    rootPath,
    searchQuery,
    services.fileService,
    shouldShowFiles,
  ]);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  const rememberSearch = useCallback(
    (scope: CommandCenterScope) => {
      if (!hasSearchQuery) return;
      setHistoryEntries(
        pushCommandCenterSearchHistory({
          workspaceKey,
          query: searchQuery,
          scope,
        }),
      );
    },
    [hasSearchQuery, searchQuery, workspaceKey],
  );

  const runCommand = useCallback(
    (command: CommandCenterCommand) => {
      rememberSearch("commands");
      close();
      // 命令自身负责报错（设置页 / 终端都有各自错误出口）；
      // 这里只保证 rejection 不会冒成未处理异常。
      void Promise.resolve(command.run()).catch(() => undefined);
    },
    [close, rememberSearch],
  );

  const selectSession = useCallback(
    (session: Session) => {
      rememberSearch("conversations");
      close();
      onSelectSession(session.id);
    },
    [close, onSelectSession, rememberSearch],
  );

  const selectFile = useCallback(
    (relativePath: string) => {
      rememberSearch("files");
      close();
      onOpenFilePreview(relativePath);
    },
    [close, onOpenFilePreview, rememberSearch],
  );

  const commandsBySection = useMemo(
    () =>
      COMMAND_CENTER_SECTION_ORDER.map((sectionId) => ({
        sectionId,
        rows: shouldShowCommands
          ? commands
              .filter((command) => command.sectionId === sectionId)
              .map((command) => ({ command, title: t(command.titleId) }))
              .filter(({ command, title }) =>
                matchesCommand(
                  { id: command.id, title, keywords: command.keywords },
                  searchQuery,
                ),
              )
          : [],
      })).filter((section) => section.rows.length > 0),
    [commands, searchQuery, shouldShowCommands],
  );

  const conversationRows = useMemo(() => {
    if (!hasSearchQuery || !shouldShowConversations) return [];
    return [...sessions]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .filter((session) =>
        matchesConversation(
          {
            title: sessionTitle(session),
            projectName: projectNameOf(session),
          },
          searchQuery,
        ),
      )
      .slice(0, COMMAND_CENTER_LIMITS.conversation);
  }, [hasSearchQuery, projectNameOf, searchQuery, sessions, shouldShowConversations]);

  const recentTaskRows = useMemo(() => {
    if (hasSearchQuery) return [];
    return [...sessions]
      .filter((session) => session.id !== activeSessionId)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, COMMAND_CENTER_LIMITS.section);
  }, [activeSessionId, hasSearchQuery, sessions]);

  const recentChangeRows = useMemo(() => {
    if (hasSearchQuery) return [];
    return [...recentChanges]
      .sort(
        (left, right) =>
          right.additions + right.deletions - (left.additions + left.deletions),
      )
      .slice(0, COMMAND_CENTER_LIMITS.section);
  }, [hasSearchQuery, recentChanges]);

  const groups = useMemo(
    () =>
      buildCommandCenterGroups({
        activeScope,
        searchQuery,
        hasSearchQuery,
        expandedSections,
        commandsBySection,
        conversations: conversationRows,
        recentTasks: recentTaskRows,
        recentChanges: recentChangeRows,
        files: filePaths,
        projectNameOf,
        runCommand,
        selectSession,
        selectFile,
      }),
    [
      activeScope,
      commandsBySection,
      conversationRows,
      expandedSections,
      filePaths,
      hasSearchQuery,
      projectNameOf,
      recentChangeRows,
      recentTaskRows,
      runCommand,
      searchQuery,
      selectFile,
      selectSession,
    ],
  );

  // 键盘导航索引：禁用行（无项目时的「新任务」）不参与。
  const selectableRows = useMemo(
    () => groups.flatMap((group) => group.rows).filter((row) => !row.disabled),
    [groups],
  );

  useEffect(() => {
    setActiveIndex((index) =>
      selectableRows.length === 0
        ? 0
        : Math.min(index, selectableRows.length - 1),
    );
  }, [selectableRows.length]);

  // 活动行滚进视口：键盘导航到折叠区外时必须可见。
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(
        `[data-command-center-index="${activeIndex}"]`,
      )
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
      const count = selectableRows.length;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) close();
        return;
      }
      if (event.target !== inputRef.current) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (count === 0 ? 0 : (index + 1) % count));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) =>
          count === 0 ? 0 : (index - 1 + count) % count,
        );
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat) selectableRows[activeIndex]?.select();
      }
    },
    [activeIndex, close, selectableRows],
  );

  if (!mounted) return null;

  const showHistory = !hasSearchQuery && historyEntries.length > 0;
  const hasAnyResult = groups.length > 0;

  // 扁平索引到渲染索引：分组渲染时按同一顺序递增（禁用行不占位）。
  let flatCursor = 0;
  const renderRows = (rows: typeof groups[number]["rows"]) =>
    rows.map((row) => {
      const index = row.disabled ? -1 : flatCursor++;
      const selected = index === activeIndex && index >= 0;
      return (
        <button
          key={row.key}
          type="button"
          role="option"
          id={index >= 0 ? `${listId}-${index}` : undefined}
          tabIndex={-1}
          aria-selected={selected}
          data-command-center-index={index >= 0 ? index : undefined}
          disabled={row.disabled}
          onMouseMove={() => {
            if (index >= 0 && index !== activeIndex) setActiveIndex(index);
          }}
          onClick={() => {
            if (!row.disabled) row.select();
          }}
          className={cn(
            "flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 py-1 text-left text-ui-base transition-colors duration-100",
            selected ? "bg-selected text-selected-foreground" : "hover:bg-menu-hover",
            row.disabled && "pointer-events-none opacity-50",
          )}
        >
          {row.node}
        </button>
      );
    });

  return createPortal(
    <div
      className={cn(
        "fixed inset-0 z-[85] flex items-start justify-center bg-[var(--color-overlay)] px-4 pt-16 duration-150",
        exiting
          ? "pointer-events-none animate-out fade-out-0 fill-mode-forwards"
          : "animate-in fade-in-0",
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        data-command-center=""
        role="dialog"
        tabIndex={-1}
        inert={exiting}
        aria-modal="true"
        aria-label={t("quickPick.title")}
        onKeyDown={onKeyDown}
        className={cn(
          "flex max-h-[calc(100dvh-8rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-[var(--shadow-menu)] duration-150",
          exiting
            ? "animate-out fade-out-0 zoom-out-95 fill-mode-forwards"
            : "animate-in fade-in-0 zoom-in-95 slide-in-from-top-2",
        )}
      >
        <div className="border-b border-border px-3 pb-2 pt-3">
          <div className="flex h-9 items-center gap-2 rounded-lg border border-input-border bg-input px-2.5 transition-colors focus-within:border-input-border-focused focus-within:ring-2 focus-within:ring-ring/10">
            <Search className="size-4 shrink-0 text-[var(--color-foreground-subtlest)]" />
            <input
              ref={inputRef}
              data-autofocus=""
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-activedescendant={selectableRows[activeIndex] ? `${listId}-${activeIndex}` : undefined}
              value={rawQuery}
              onChange={(event) => setRawQuery(event.target.value)}
              placeholder={t("commandCenter.placeholder")}
              aria-label={t("quickPick.title")}
              className="min-w-0 flex-1 bg-transparent text-ui-base leading-5 text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtlest)]"
            />
            <button
              type="button"
              aria-label={t("common.close")}
              onClick={close}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)]"
            >
              <X className="size-3.5" />
            </button>
          </div>
          <div
            role="tablist"
            aria-label={t("commandCenter.scopeTabs")}
            className="-mx-1 mt-1.5 flex gap-1 overflow-x-auto px-1 pb-0.5 scrollbar-hide"
          >
            <ScopeButton
              active={activeScope === "all"}
              label={t("commandCenter.scope.all")}
              onClick={() => setScope("all")}
            >
              <ListIcon className="size-3" />
            </ScopeButton>
            <ScopeButton
              active={activeScope === "commands"}
              label={t("commandCenter.scope.commands")}
              onClick={() => setScope("commands")}
            >
              <Rocket className="size-3" />
            </ScopeButton>
            <ScopeButton
              active={activeScope === "conversations"}
              label={t("commandCenter.scope.conversations")}
              onClick={() => setScope("conversations")}
            >
              <MessagesSquare className="size-3" />
            </ScopeButton>
            <ScopeButton
              active={activeScope === "files"}
              label={t("commandCenter.scope.files")}
              onClick={() => setScope("files")}
            >
              <FileIcon className="size-3" />
            </ScopeButton>
          </div>
        </div>

        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={t("quickPick.title")}
          className="max-h-[min(440px,calc(100dvh-15rem))] min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
        >
          {groups.map((group, groupIndex) => (
            <div key={`${group.id}:${groupIndex}`} className="px-0.5 pb-1">
              {group.heading ? (
                <div className="px-2.5 pb-1 pt-2 text-ui-sm font-medium text-[var(--color-foreground-subtle)]">
                  {group.heading}
                </div>
              ) : null}
              {renderRows(group.rows)}
              {group.moreCount !== null ? (
                <button
                  type="button"
                  onClick={() =>
                    setExpandedSections((current) =>
                      new Set(current).add(group.id),
                    )
                  }
                  className="mt-0.5 flex min-h-7 w-full items-center gap-1.5 rounded-xl px-2.5 pl-8 text-left text-ui-base text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
                >
                  {t("commandCenter.moreResults")}
                  <ChevronDown className="size-3.5" />
                </button>
              ) : null}
            </div>
          ))}

          {hasSearchQuery && filesLoading ? (
            <p className="px-4 py-3 text-ui-sm text-[var(--color-foreground-subtle)]">
              {t("vela.commandCenter.loadingFiles")}
            </p>
          ) : null}
          {hasSearchQuery && filesError ? (
            <p className="px-4 py-3 text-ui-sm text-[var(--color-danger)]">
              {filesError}
            </p>
          ) : null}
          {hasSearchQuery && !hasAnyResult && !filesLoading ? (
            <p className="px-4 py-6 text-center text-ui-base text-[var(--color-foreground-subtlest)]">
              {t("commandCenter.noResults")}
            </p>
          ) : null}
        </div>

        {showHistory ? (
          <SearchHistory
            entries={historyEntries}
            expanded={historyExpanded}
            onToggleExpanded={() => setHistoryExpanded((value) => !value)}
            onPickEntry={(entry) => {
              const prefix = scopeToPrefix(entry.scope);
              setManualScope(entry.scope);
              setRawQuery(prefix ? `${prefix}${entry.query}` : entry.query);
            }}
            onClear={() => {
              clearCommandCenterSearchHistory(workspaceKey);
              setHistoryEntries([]);
            }}
          />
        ) : null}
      </div>
    </div>,
    document.body,
  );

  function setScope(scope: CommandCenterScope): void {
    setManualScope(scope);
    // 有显式前缀时，切标签页要同时把前缀从输入里去掉（ZCode setScope 同语义）。
    if (resolved.explicitScope) setRawQuery(searchQuery);
  }
}

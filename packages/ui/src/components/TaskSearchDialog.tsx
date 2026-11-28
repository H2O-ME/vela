import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import type { Project, Session } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { usePresence } from "../lib/usePresence.js";
import { formatSidebarRelativeTime } from "../lib/sidebarTimeline.js";
import { t } from "../i18n/messages.js";

/**
 * 任务搜索。
 *
 * 对齐 ZCode 的 `TaskSearchDialog`：Ctrl/Cmd+K 打开、输入即过滤、↑/↓ 选择、
 * Enter 跳转、Esc 关闭。ZCode 的命令中心另外包含命令与项目切换，Vela 目前
 * 只索引任务标题与项目名，因此不展示无法执行的命令分组。
 *
 * 结果来自 store 里已经拉全的会话列表（跨项目），不额外发 RPC。
 */
export function TaskSearchDialog({
  open,
  projects,
  sessions,
  activeSessionId,
  onSelect,
  onClose,
}: {
  open: boolean;
  projects: Project[];
  sessions: Session[];
  activeSessionId: string | null;
  onSelect(sessionId: string): void;
  onClose(): void;
}) {
  const { mounted, exiting } = usePresence(open, 150);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  const results = useMemo(() => {
    const normalized = query.normalize("NFKC").trim().toLowerCase();
    const tokens = normalized.split(/\s+/).filter(Boolean);
    const ordered = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
    if (tokens.length === 0) return ordered;
    return ordered.filter((session) => {
      const projectName = projectNames.get(session.projectId) ?? "";
      const title = session.title;
      const haystack = `${title} ${projectName}`.normalize("NFKC").toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [projectNames, query, sessions]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    setActiveIndex((index) => (results.length === 0 ? 0 : Math.min(index, results.length - 1)));
  }, [results.length]);

  // 焦点可能已经离开输入框（例如点了结果行外部）：Escape 仍需关闭整个浮层。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  if (!mounted) return null;

  const select = (session: Session | undefined): void => {
    if (!session) return;
    onSelect(session.id);
    onClose();
  };

  return createPortal(
    <div
      className={cn(
        "fixed inset-0 z-[80] flex items-start justify-center bg-[var(--color-overlay)] p-4 pt-[12vh] duration-150",
        exiting
          ? "pointer-events-none animate-out fade-out-0 fill-mode-forwards"
          : "animate-in fade-in-0",
      )}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("vela.sidebar.searchTitle")}
        className={cn(
          "flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-menu)] duration-150",
          exiting
            ? "animate-out fade-out-0 zoom-out-95 fill-mode-forwards"
            : "animate-in fade-in-0 zoom-in-95 slide-in-from-top-2",
        )}
      >
        <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-3">
          <Search className="size-4 shrink-0 text-[var(--color-foreground-subtlest)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((index) => Math.min(index + 1, Math.max(0, results.length - 1)));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(index - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                select(results[activeIndex]);
              }
            }}
            aria-label={t("vela.sidebar.searchTitle")}
            placeholder={t("vela.sidebar.searchPlaceholder")}
            className="h-11 min-w-0 flex-1 bg-transparent text-ui-base text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-foreground-subtlest)]"
          />
          <span className="shrink-0 rounded border border-[var(--color-border)] px-1.5 py-0.5 font-mono text-ui-xs text-[var(--color-foreground-subtlest)]">
            Esc
          </span>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={onClose}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)]"
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {results.length === 0 ? (
            <p className="px-2 py-6 text-center text-ui-base text-[var(--color-foreground-subtlest)]">
              {t("vela.sidebar.searchEmpty")}
            </p>
          ) : (
            results.map((session, index) => {
              const title =
                session.titleSource === "default"
                  ? t("taskList.untitled")
                  : session.title || t("taskList.untitled");
              return (
                <button
                  key={session.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => select(session)}
                  className={cn(
                    "flex h-9 w-full items-center gap-3 rounded-md px-2 text-left transition-colors",
                    index === activeIndex ? "bg-[var(--color-surface-hover)]" : undefined,
                  )}
                >
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      session.id === activeSessionId
                        ? "bg-[var(--color-foreground)]"
                        : "bg-transparent",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate text-ui-base text-[var(--color-foreground)]">
                    {title}
                  </span>
                  <span className="max-w-[35%] shrink-0 truncate text-ui-xs text-[var(--color-foreground-subtle)]">
                    {projectNames.get(session.projectId) ?? ""}
                  </span>
                  <span className="shrink-0 text-ui-xs text-[var(--color-foreground-subtlest)]">
                    {formatSidebarRelativeTime(session.updatedAt)}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

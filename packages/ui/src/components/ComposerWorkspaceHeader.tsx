import { useEffect, useState } from "react";
import { Check, ChevronDown, Folder, FolderPlus, GitBranch, Loader2, Plus } from "lucide-react";
import { useDismissOnApprovalNavigation, useVelaServices, useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { t } from "../i18n/messages.js";

/**
 * 草稿 composer 顶部的项目/分支栏。
 *
 * 布局照 ZCode `ProjectComposerMenu` + `GitBranchSwitcher` 在
 * `ConversationComposer` contextHeader 里的组合：
 * - 项目胶囊：`rounded-full`、文件夹图标 16px、名称截断、右侧 chevron；
 * - 分支胶囊：同一几何，显示当前 git 分支（Vela 暂无切分支服务，因此不可点击）；
 * - 尾部 `+`：添加项目（ZCode 同位置入口）。
 *
 * 菜单向上展开（`bottom-full`），与 ZCode 草稿菜单的 `side="top"` 一致。
 */
export function ComposerWorkspaceHeader() {
  const projects = useVelaStore((state) => state.projects);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const selectProject = useVelaStore((state) => state.selectProject);
  const addProject = useVelaStore((state) => state.addProject);
  const { gitService } = useVelaServices();

  const [menuOpen, setMenuOpen] = useState(false);
  useDismissOnApprovalNavigation(menuOpen, () => setMenuOpen(false));
  const [adding, setAdding] = useState(false);
  const [branch, setBranch] = useState<string | null>(null);
  const [gitError, setGitError] = useState<string | null>(null);

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const rootPath = activeProject?.rootPath ?? null;

  useEffect(() => {
    setGitError(null);
    setBranch(null);
    if (!rootPath) return;
    let disposed = false;
    void gitService
      .status({ rootPath })
      .then((result) => {
        if (!disposed) setBranch(result.isRepository ? result.branch : null);
      })
      .catch((error: unknown) => {
        if (!disposed) setGitError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      disposed = true;
    };
  }, [gitService, rootPath]);

  async function handleAddProject() {
    const picked = await window.vela?.pickDirectory();
    if (!picked) return;
    setAdding(true);
    try {
      await addProject(picked);
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-0 app-no-drag">
      <div className="relative flex min-w-0 items-center">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
          className="flex h-7 min-w-0 max-w-[15rem] items-center gap-1.5 rounded-full pl-3 pr-2 text-ui-base text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-hover)]"
        >
          <Folder className="size-4 shrink-0 text-[var(--color-foreground-subtle)]" strokeWidth={1.8} />
          <span className="block max-w-full truncate">
            {activeProject?.name ?? t("vela.selectProject")}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]" strokeWidth={1.8} />
        </button>

        {menuOpen ? (
          <>
            {/* 点击外部关闭：ZCode 用 Radix 的 outside-pointer 事件，这里用透明遮罩等价实现。 */}
            <div className="fixed inset-0 z-20" onClick={() => setMenuOpen(false)} />
            <div
              role="menu"
              className="absolute bottom-full left-0 z-30 mb-1 flex w-72 max-w-[calc(100vw-2rem)] origin-bottom-left flex-col rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] p-1 shadow-[var(--shadow-menu)] duration-100 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-1 motion-reduce:animate-none"
            >
              <div className="max-h-60 min-h-0 overflow-y-auto">
                {projects.length === 0 ? (
                  <div className="px-2 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
                    {t("vela.emptyProjects")}
                  </div>
                ) : (
                  projects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        void selectProject(project.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-base text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-hover)]"
                    >
                      <Folder className="size-4 shrink-0 text-[var(--color-foreground-subtle)]" strokeWidth={1.8} />
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      {project.id === activeProjectId ? (
                        <Check className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]" strokeWidth={2} />
                      ) : null}
                    </button>
                  ))
                )}
              </div>
              <div className="mt-1 shrink-0 border-t border-[var(--color-border)] pt-1">
                <button
                  type="button"
                  role="menuitem"
                  disabled={adding}
                  onClick={() => void handleAddProject()}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-base text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-50"
                >
                  <FolderPlus className="size-4 shrink-0 text-[var(--color-foreground-subtle)]" strokeWidth={1.8} />
                  <span className="min-w-0 flex-1 truncate">{t("workspaceSidebar.addProject")}</span>
                </button>
              </div>
            </div>
          </>
        ) : null}
      </div>

      {gitError ? <span role="status" title={gitError} className="text-ui-xs text-[var(--color-foreground-subtle)]">{gitError}</span> : null}
      {branch ? (
        <span
          title={branch}
          className="flex h-7 min-w-0 items-center gap-1.5 rounded-full pl-3 pr-2 text-ui-base text-[var(--color-foreground-subtle)]"
        >
          <GitBranch className="size-4 shrink-0" strokeWidth={1.8} />
          <span className="max-w-[10rem] truncate">{branch}</span>
        </span>
      ) : null}

      <Button
        variant="ghost"
        size="icon-sm"
        className="ml-0.5 rounded-full"
        title={t("workspaceSidebar.addProject")}
        aria-label={t("workspaceSidebar.addProject")}
        disabled={adding}
        onClick={() => void handleAddProject()}
      >
        {adding ? (
          <Loader2 className="size-4 animate-spin" strokeWidth={1.8} />
        ) : (
          <Plus className="size-4" strokeWidth={1.8} />
        )}
      </Button>
    </div>
  );
}

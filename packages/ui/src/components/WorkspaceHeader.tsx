import { useRef, useState } from "react";
import {
  AlertCircle,
  Copy,
  Ellipsis,
  Folder,
  FolderOpen,
  Inbox,
  Loader2,
  PanelLeft,
  PanelRightOpen,
  Pencil,
  SquareTerminal,
  X,
} from "lucide-react";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { useAddProject } from "../lib/useAddProject.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { MenuItem, MenuPopover } from "./ui/menu-popover.js";
import { PromptDialog } from "./ui/prompt-dialog.js";
import { WindowControls } from "./WindowControls.js";
import { VelaHorizon } from "./VelaHorizon.js";

/**
 * 会话面板头部。
 *
 * 照 ZCode `WorkspaceHeader` 的草稿 / 已开始两态：草稿态左侧留空、
 * 独立草稿不显示分隔线，打开侧面板时两侧顶栏对齐。窗控在 Side Pane 关闭时归属这里，
 * 打开时移到 Side Header（见 Workbench）。
 */
export function WorkspaceHeader({
  title,
  projectName,
  sessionId,
  workspacePath,
  hasStartedTask,
  connected,
  sidebarCollapsed,
  onToggleSidebar,
  terminalOpen,
  onToggleTerminal,
  sidePaneOpen,
  onToggleSidePane,
  variant = "workspace",
}: {
  title: string;
  projectName?: string;
  /** 当前会话 id：顶栏「…」菜单的复制/重命名都需要落库身份。 */
  sessionId: string | null;
  workspacePath: string | null;
  /** 草稿态（还没有任何内容行）对齐 ZCode `variant="draft"`：左侧留空、分隔线透明。 */
  hasStartedTask: boolean;
  connected: boolean;
  sidebarCollapsed: boolean;
  onToggleSidebar(): void;
  terminalOpen: boolean;
  onToggleTerminal?: () => void;
  sidePaneOpen: boolean;
  onToggleSidePane?: () => void;
  /** 插件市场只复用窗口 chrome，不显示当前会话的工作区上下文。 */
  variant?: "workspace" | "plugin-store";
}) {
  const pluginStore = variant === "plugin-store";
  return (
    <header
      className={cn(
        // 照 ZCode WorkspaceHeader：顶栏始终落在面板背景色上（不再用白色 bg-header 盖一条），
        // 任务态底边是 border-border/50，草稿态透明。
        "relative flex h-12 w-full flex-none items-center justify-between gap-2 border-b bg-background p-2 app-drag",
        pluginStore ? "border-border" : hasStartedTask ? "border-border/50" : "border-transparent",
      )}
    >
      {pluginStore ? (
        <div className="flex min-w-0 flex-1 items-center gap-1.5 app-no-drag">
          {/* 插件市场只复用窗口 chrome：不显示当前会话标题/路径/菜单，
              但侧栏收起后顶栏仍是唯一重开入口（与 workspace 变体同纪律）。 */}
          {sidebarCollapsed ? (
            <Button
              variant="ghost"
              size="icon-sm"
              title={t("vela.sidebar.expand")}
              aria-label={t("vela.sidebar.expand")}
              onClick={onToggleSidebar}
            >
              <PanelLeft className="size-4" strokeWidth={1.8} />
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex min-w-0 max-w-full items-center gap-1.5 app-no-drag">
          {/* 侧栏收起后徽标一起消失：头部保留唯一的重开入口（ZCode 的
              桌面顶栏在任何侧栏状态下都保留 toggle）。 */}
          {sidebarCollapsed ? (
            <Button
              variant="ghost"
              size="icon-sm"
              title={t("vela.sidebar.expand")}
              aria-label={t("vela.sidebar.expand")}
              onClick={onToggleSidebar}
            >
              <PanelLeft className="size-4" strokeWidth={1.8} />
            </Button>
          ) : null}
          {hasStartedTask ? (
            <>
              {workspacePath ? (
                // 照 ZCode WorkspaceHeader：工作区上下文收成图标按钮（名称/路径交给 hover 提示），
                // 侧面板挤压标题宽度时仍保留项目标识，不再整段面包屑突然消失。
                <span
                  title={`${projectName ?? workspacePath} · ${workspacePath}`}
                  aria-label={`工作区 · ${projectName ?? workspacePath}`}
                  className="ml-0.5 flex size-7 shrink-0 items-center justify-center text-foreground-subtle"
                >
                  <Folder className="size-4" strokeWidth={1.8} aria-hidden="true" />
                </span>
              ) : null}
              <span title={title} className="min-w-0 truncate text-ui-base font-medium text-foreground">
                {title}
              </span>
              {sessionId ? (
                <TaskHeaderMenu
                  sessionId={sessionId}
                  title={title}
                  workspacePath={workspacePath}
                />
              ) : null}
            </>
          ) : (
            // ZCode 草稿 header 左侧是 aria-hidden 占位：上下文入口只属于已开始的会话。
            <div className="min-w-0 flex-1" aria-hidden="true" />
          )}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-0.5 app-no-drag">
        {!pluginStore && !connected ? (
          // 断线徽标：bootstrap 一开始就 setConnected(true)，所以 !connected
          // 只会在 peer 关闭后出现——静态警示，不转圈（转圈是"还在连"的语义）。
          <span className="flex shrink-0 items-center gap-1 pr-1.5 text-ui-xs text-[var(--color-danger)]">
            <span
              className="size-1.5 rounded-full bg-current"
              aria-hidden="true"
            />
            {t("workspace.disconnected")}
          </span>
        ) : null}
        {!pluginStore && onToggleTerminal ? (
          <Button
            variant="ghost"
            size="icon"
            title={t("terminal.title")}
            aria-pressed={terminalOpen}
            className="aria-pressed:bg-selected aria-pressed:text-selected-foreground"
            onClick={onToggleTerminal}
          >
            <SquareTerminal className="size-4" strokeWidth={1.8} />
          </Button>
        ) : null}
        {!pluginStore && !sidePaneOpen && onToggleSidePane ? (
          <Button
            variant="ghost"
            size="icon"
            title={t("workspace.openSidePane")}
            onClick={onToggleSidePane}
          >
            <PanelRightOpen className="size-4" strokeWidth={1.8} />
          </Button>
        ) : null}
        {!sidePaneOpen ? <WindowControls /> : null}
      </div>
    </header>
  );
}

/**
 * 顶栏任务菜单（照 ZCode `WorkspaceHeaderSections` 的「…」+ `TaskActionMenuContent`）。
 *
 * ZCode 的菜单项比 Vela 多出置顶/未读/重启/打开目录/查看轨迹等，但那些都依赖
 * 对应服务；Vela 只保留已有能力的子集：重命名（`session.patch`）、复制任务路径
 * 与复制会话 ID（纯 clipboard）。ZCode 的 header 本身不提供归档/删除——归档
 * 依赖侧栏的实时运行态，删除只在归档区，因此这里也不放这两项。
 */
function TaskHeaderMenu({
  sessionId,
  title,
  workspacePath,
}: {
  sessionId: string;
  title: string;
  workspacePath: string | null;
}) {
  const patchSession = useVelaStore((state) => state.patchSession);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);

  async function submitRename(value: string): Promise<void> {
    setBusy(true);
    try {
      await patchSession({ sessionId, title: value });
      setRenameOpen(false);
    } finally {
      setBusy(false);
    }
  }

  function copyText(value: string): void {
    setMenuOpen(false);
    void navigator.clipboard.writeText(value);
  }

  return (
    <>
      <span ref={anchorRef} className="flex shrink-0 items-center">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("common.more")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={t("common.more")}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <Ellipsis className="size-4" strokeWidth={1.8} />
        </Button>
      </span>

      <MenuPopover
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        anchorRef={anchorRef}
        side="bottom"
        align="start"
        className="w-48"
      >
        <MenuItem
          icon={<Pencil />}
          onSelect={() => {
            setMenuOpen(false);
            setRenameOpen(true);
          }}
        >
          {t("taskList.rename")}
        </MenuItem>
        <MenuItem
          icon={<Inbox />}
          onSelect={() => {
            setMenuOpen(false);
            void patchSession({ sessionId, unread: true });
          }}
        >
          {t("taskList.markAsUnread")}
        </MenuItem>
        {workspacePath ? (
          <>
            <MenuItem
              icon={<FolderOpen />}
              onSelect={() => {
                setMenuOpen(false);
                void window.vela?.showItemInFolder(workspacePath);
              }}
            >
              {t("appHeader.openInFileManager")}
            </MenuItem>
            <MenuItem icon={<Copy />} onSelect={() => copyText(workspacePath)}>
              {t("appHeader.copyTaskPath")}
            </MenuItem>
          </>
        ) : null}
        <MenuItem icon={<Copy />} onSelect={() => copyText(sessionId)}>
          {t("appHeader.copySessionId")}
        </MenuItem>
      </MenuPopover>

      <PromptDialog
        open={renameOpen}
        titleId="workspace-task-rename-title"
        title={t("taskList.rename")}
        label={t("taskList.renamePlaceholder")}
        initialValue={title}
        placeholder={t("taskList.renamePlaceholder")}
        confirmLabel={t("common.confirm")}
        busy={busy}
        onConfirm={(value) => void submitRename(value)}
        onCancel={() => setRenameOpen(false)}
      />
    </>
  );
}

export function ErrorBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss(): void;
}) {
  return (
    <div className="flex flex-none items-start gap-2 border-b border-[var(--color-danger)]/25 bg-[var(--color-danger-surface)] px-3 py-2 animate-in fade-in-0 slide-in-from-top-1 duration-150 motion-reduce:animate-none">
      <AlertCircle
        className="mt-0.5 size-3.5 flex-none text-[var(--color-danger)]"
        strokeWidth={2}
      />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-ui-sm leading-relaxed text-[var(--color-danger)] select-text">
        {message}
      </span>
      <button
        type="button"
        onClick={onDismiss}
        className="flex-none rounded-md p-0.5 text-[var(--color-danger)] opacity-60 transition-opacity hover:opacity-100"
        aria-label={t("common.close")}
      >
        <X className="size-3.5" strokeWidth={2} />
      </button>
    </div>
  );
}

/**
 * 未选中项目时的空态。
 *
 * 选中项目但还没有会话的情况不走这里：对齐 ZCode 草稿页，由
 * `DraftGreeting` + composer 承担，首次发送时自动建会话。
 */
export function NoProjectSelected() {
  const { adding, addProject } = useAddProject();
  const loading = useVelaStore((s) => s.directoryStatus === "loading");
  const projects = useVelaStore((s) => s.projects);
  const selectProject = useVelaStore((s) => s.selectProject);
  return (
    <div className="flex w-full flex-col items-center text-center">
      <VelaHorizon />
      {loading ? <p role="status" className="mt-5 text-ui-base text-foreground-subtle">正在加载工作区…</p> : <>
      <h1 className="mt-5 text-ui-welcome font-medium text-foreground">{t("vela.noProjectSelected")}</h1>
      <p className="mt-2 text-ui-base leading-relaxed text-foreground-subtle">{t("vela.addProjectHint")}</p>
      <Button
        variant="primary"
        size="md"
        className="mt-6 h-10 gap-2 rounded-xl px-5"
        disabled={adding}
        onClick={() => void addProject()}
      >
        {adding ? (
          <Loader2 className="size-3.5 animate-spin" strokeWidth={1.8} />
        ) : (
          <FolderOpen className="size-3.5" strokeWidth={1.8} />
        )}
        {t("vela.openFolder")}
      </Button>
      {projects.length > 0 && (
        <div className="mt-6 w-full max-w-sm border-t border-border pt-3 text-left">
          <h2 className="px-2 py-1 text-ui-sm font-medium text-foreground-subtle">已有项目</h2>
          {projects.map((project) => (
            <button type="button" key={project.id} title={project.rootPath} onClick={() => void selectProject(project.id)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-ui-base hover:bg-hover">
              <Folder className="size-4 shrink-0 text-foreground-subtle" />
              <span className="max-w-[50%] truncate font-medium">{project.name}</span>
              <span className="ml-auto min-w-0 truncate text-ui-sm text-foreground-subtle">{project.rootPath}</span>
            </button>
          ))}
        </div>
      )}
      </>}
    </div>
  );
}

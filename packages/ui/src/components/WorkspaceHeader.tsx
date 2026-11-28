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

/**
 * 会话面板头部。
 *
 * 照 ZCode `WorkspaceHeader` 的草稿 / 已开始两态：草稿态左侧留空、
 * 下边框透明；已开始态显示项目图标与标题。窗控在 Side Pane 关闭时归属这里，
 * 打开时移到 Side Header（见 Workbench）。
 */
export function WorkspaceHeader({
  title,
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
}: {
  title: string;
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
}) {
  return (
    <header
      className={cn(
        "relative flex h-12 w-full flex-none items-center justify-between gap-2 border-b p-2 app-drag",
        hasStartedTask
          ? "border-[var(--color-border)]/50"
          : "border-transparent",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden app-no-drag">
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
              <span
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--color-foreground-subtle)]"
                title={workspacePath}
              >
                <Folder className="size-4" strokeWidth={1.8} />
              </span>
            ) : null}
            <span className="min-w-0 truncate text-ui-base font-semibold text-[var(--color-foreground)]">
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

      <div className="flex shrink-0 items-center gap-0.5 app-no-drag">
        {!connected ? (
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
        {onToggleTerminal ? (
          <Button
            variant="ghost"
            size="icon"
            title={t("terminal.title")}
            aria-pressed={terminalOpen}
            className={
              terminalOpen
                ? "bg-[var(--color-selected)] !text-[var(--color-foreground)]"
                : undefined
            }
            onClick={onToggleTerminal}
          >
            <SquareTerminal className="size-4" strokeWidth={1.8} />
          </Button>
        ) : null}
        {!sidePaneOpen && onToggleSidePane ? (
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
  return (
    <div className="flex max-w-sm flex-col items-center gap-2 px-6 text-center">
      <p className="text-ui-base text-[var(--color-foreground-subtle)]">
        {t("vela.noProjectSelected")}
      </p>
      <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-subtlest)]">
        {t("vela.addProjectHint")}
      </p>
      {/* 空态必须有下一步动作：只放说明文字会让用户停在一个无法输入的 composer 前。 */}
      <Button
        variant="secondary"
        size="sm"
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
    </div>
  );
}

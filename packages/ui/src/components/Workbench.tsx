import { useState } from "react";
import { AlertCircle, Settings, X } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { ProjectSidebar } from "./ProjectSidebar.js";
import { ConversationTimeline } from "./ConversationTimeline.js";
import { Composer } from "./Composer.js";
import { PermissionBar } from "./PermissionBar.js";
import { SettingsPanel } from "./SettingsPanel.js";
import { Button } from "./ui/button.js";

/**
 * 工作台外壳。
 *
 * 布局是固定的三段式：侧边栏（264px）| 会话区（自适应）| 可选设置浮层。
 * 不做多标签、不做分屏——这些属于后续演进，当前先把"一个项目、一个会话、
 * 一条时间线"打磨到可靠。过早加布局复杂度会让状态管理失控。
 */
export function Workbench() {
  const connected = useVelaStore((state) => state.connected);
  const errorMessage = useVelaStore((state) => state.errorMessage);
  const clearError = useVelaStore((state) => state.clearError);
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const projects = useVelaStore((state) => state.projects);
  const rows = useVelaStore((state) => state.rows);
  const createSession = useVelaStore((state) => state.createSession);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--color-background)]">
      <ProjectSidebar />

      <main className="flex min-w-0 flex-1 flex-col bg-[var(--color-panel)]">
        <WorkspaceHeader
          title={activeProject?.name ?? "Vela"}
          subtitle={activeProject?.rootPath ?? null}
          onOpenSettings={() => setSettingsOpen(true)}
          connected={connected}
        />

        {errorMessage ? (
          <ErrorBanner message={errorMessage} onDismiss={clearError} />
        ) : null}

        {activeSessionId ? (
          <>
            <ConversationTimeline
              rows={rows}
              emptyState={
                <EmptySession onCreateSession={() => void createSession()} hasSession />
              }
            />
            <PermissionBar />
            <Composer />
          </>
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <EmptySession
              onCreateSession={() => void createSession()}
              hasSession={false}
              projectSelected={activeProject !== null}
            />
          </div>
        )}
      </main>

      {settingsOpen ? <SettingsPanel onClose={() => setSettingsOpen(false)} /> : null}
    </div>
  );
}

function WorkspaceHeader({
  title,
  subtitle,
  onOpenSettings,
  connected,
}: {
  title: string;
  subtitle: string | null;
  onOpenSettings(): void;
  connected: boolean;
}) {
  return (
    <header className="flex h-11 flex-none items-center gap-3 border-b border-[var(--color-border)] px-4 app-drag">
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="truncate text-ui-base font-medium text-[var(--color-foreground)]">
          {title}
        </span>
        {subtitle ? (
          <span className="truncate font-mono text-ui-xs text-[var(--color-foreground-faint)]">
            {subtitle}
          </span>
        ) : null}
      </div>
      {!connected ? (
        <span className="flex-none text-ui-xs text-[var(--color-danger)]">disconnected</span>
      ) : null}
      <Button
        variant="ghost"
        size="icon"
        title="Settings"
        className="app-no-drag flex-none"
        onClick={onOpenSettings}
      >
        <Settings className="size-3.5" strokeWidth={1.8} />
      </Button>
    </header>
  );
}

function ErrorBanner({ message, onDismiss }: { message: string; onDismiss(): void }) {
  return (
    <div className="flex flex-none items-start gap-2 border-b border-[var(--color-danger)]/25 bg-[var(--color-danger-surface)] px-4 py-2">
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
        className="flex-none rounded p-0.5 text-[var(--color-danger)] opacity-60 transition-opacity hover:opacity-100"
        aria-label="Dismiss"
      >
        <X className="size-3.5" strokeWidth={2} />
      </button>
    </div>
  );
}

function EmptySession({
  onCreateSession,
  hasSession,
  projectSelected,
}: {
  onCreateSession(): void;
  hasSession: boolean;
  projectSelected?: boolean;
}) {
  if (hasSession) {
    return (
      <div className="flex max-w-md flex-col items-center gap-2 px-6 text-center">
        <p className="text-ui-base text-[var(--color-foreground-muted)]">
          Describe a task to get started.
        </p>
        <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-faint)]">
          Vela can read and edit files, search the workspace, and run commands — asking for
          your approval before anything risky.
        </p>
      </div>
    );
  }

  if (projectSelected === false) {
    return (
      <div className="flex max-w-sm flex-col items-center gap-2 px-6 text-center">
        <p className="text-ui-base text-[var(--color-foreground-muted)]">No project selected</p>
        <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-faint)]">
          Add a local folder from the sidebar to begin.
        </p>
      </div>
    );
  }

  return (
    <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
      <p className="text-ui-lg font-medium text-[var(--color-foreground)]">Ready when you are</p>
      <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-faint)]">
        Create a session in this project to start working with the agent.
      </p>
      <Button variant="secondary" size="sm" onClick={onCreateSession}>
        New session
      </Button>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus, FolderOpen, Folder, Loader2, CircleDot } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";
import { Sidebar, SidebarDragRegion, SidebarRow, SidebarSection } from "./Sidebar.js";
import { cn } from "../lib/cn.js";

/**
 * 项目与会话导航栏。
 *
 * 层级只有两层（项目 → 会话）：Vela 的产品模型里没有第三层，
 * 刻意不做无限嵌套的树，因为 Agent 工作台的核心单位是"会话"而不是"文件"。
 *
 * 状态访问统一走 `useVelaStore(selector)`（照 ZCode 的 `useZCodeStore`）：
 * 组件订阅自己需要的字段，不订阅整个 store——流式输出下每个 delta
 * 都会重渲染整棵树，订阅范围过大直接表现为输入卡顿。
 */
export function ProjectSidebar() {
  const projects = useVelaStore((state) => state.projects);
  const sessions = useVelaStore((state) => state.sessions);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const activeSessionId = useVelaStore((state) => state.activeSessionId);
  const loadingSessions = useVelaStore((state) => state.loadingSessions);

  const selectProject = useVelaStore((state) => state.selectProject);
  const selectSession = useVelaStore((state) => state.selectSession);
  const createSession = useVelaStore((state) => state.createSession);
  const addProject = useVelaStore((state) => state.addProject);

  const [adding, setAdding] = useState(false);

  async function handleAddProject() {
    const rootPath = await window.vela?.pickDirectory();
    if (!rootPath) return;
    setAdding(true);
    try {
      await addProject(rootPath);
    } finally {
      setAdding(false);
    }
  }

  return (
    <Sidebar>
      <SidebarDragRegion />

      <div className="flex flex-none items-center gap-1 px-2 pb-2 app-no-drag">
        <Button
          variant="ghost"
          size="sm"
          className="flex-1 justify-start text-[var(--color-foreground)]"
          onClick={() => void createSession()}
          disabled={!activeProjectId}
        >
          <MessageSquarePlus className="size-3.5" strokeWidth={1.8} />
          New session
        </Button>
        <Button
          variant="ghost"
          size="icon"
          title="Add project"
          onClick={() => void handleAddProject()}
          disabled={adding}
        >
          {adding ? (
            <Loader2 className="size-3.5 animate-spin" strokeWidth={1.8} />
          ) : (
            <FolderOpen className="size-3.5" strokeWidth={1.8} />
          )}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pt-1">
        {projects.length === 0 ? (
          <EmptyProjects onAdd={() => void handleAddProject()} />
        ) : (
          <div className="flex flex-col gap-3">
            <SidebarSection title="Projects">
              {projects.map((project) => (
                <SidebarRow
                  key={project.id}
                  active={project.id === activeProjectId}
                  title={project.rootPath}
                  onClick={() => void selectProject(project.id)}
                >
                  <Folder className="size-3.5 flex-none" strokeWidth={1.8} />
                  <span className="truncate">{project.name}</span>
                </SidebarRow>
              ))}
            </SidebarSection>

            {activeProjectId ? (
              <SidebarSection
                title="Sessions"
                action={
                  loadingSessions ? (
                    <Loader2
                      className="size-3 animate-spin text-[var(--color-foreground-faint)]"
                      strokeWidth={1.8}
                    />
                  ) : null
                }
              >
                {sessions.length === 0 ? (
                  <p className="px-2 py-1.5 text-ui-sm text-[var(--color-foreground-faint)]">
                    No sessions yet
                  </p>
                ) : (
                  sessions.map((session) => (
                    <SidebarRow
                      key={session.id}
                      active={session.id === activeSessionId}
                      onClick={() => void selectSession(session.id)}
                    >
                      <SessionStatusDot status={session.status} />
                      <span className="truncate">{session.title || "Untitled"}</span>
                    </SidebarRow>
                  ))
                )}
              </SidebarSection>
            ) : null}
          </div>
        )}
      </div>
    </Sidebar>
  );
}

/**
 * 会话状态指示点。
 *
 * 用极小的点而不是文字徽章：会话列表是高频扫视区域，
 * 每个条目都带文字状态会让列表变得嘈杂。
 */
function SessionStatusDot({ status }: { status: string }) {
  const color =
    status === "running"
      ? "text-[var(--color-accent)]"
      : status === "error"
        ? "text-[var(--color-danger)]"
        : status === "waiting_approval"
          ? "text-[var(--color-warning)]"
          : "text-[var(--color-foreground-faint)]";

  return (
    <CircleDot
      className={cn("size-3 flex-none", color, status === "running" && "animate-pulse")}
      strokeWidth={2}
    />
  );
}

function EmptyProjects({ onAdd }: { onAdd(): void }) {
  return (
    <div className="flex flex-col items-start gap-2 px-3 py-2">
      <p className="text-ui-sm leading-relaxed text-[var(--color-foreground-faint)]">
        Add a local project folder to start a session.
      </p>
      <Button variant="secondary" size="sm" onClick={onAdd}>
        <FolderOpen className="size-3.5" strokeWidth={1.8} />
        Open folder
      </Button>
    </div>
  );
}

/** 订阅自动滚动：仅当用户已在底部时跟随新内容。 */
export function useStickToBottom(dependency: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const onScroll = () => {
      const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
      stickRef.current = distance < 48;
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const element = ref.current;
    if (!element || !stickRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [dependency]);

  return ref;
}

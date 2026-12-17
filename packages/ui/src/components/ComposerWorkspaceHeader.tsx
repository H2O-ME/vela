import { useRef, useState } from "react";
import { ChevronDown, Folder, FolderPlus, GitBranch, Loader2 } from "lucide-react";
import { useVelaStore } from "../store/StoreProvider.js";
import { useAddProject } from "../lib/useAddProject.js";
import { t } from "../i18n/messages.js";
import { useGitChanges } from "./GitStatusRepositoryContext.js";
import { MenuItem, MenuPopover, MenuSeparator } from "./ui/menu-popover.js";

/** ZCode ProjectComposerMenu。当前项目和 Git 分支同排，添加项目归入项目菜单。 */
export function ComposerWorkspaceHeader() {
  const projects = useVelaStore((state) => state.projects);
  const activeProjectId = useVelaStore((state) => state.activeProjectId);
  const selectProject = useVelaStore((state) => state.selectProject);
  const { adding, addProject } = useAddProject();
  const { result, error } = useGitChanges();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const activeProject = projects.find((project) => project.id === activeProjectId);
  const name = activeProject?.name ?? t("vela.selectProject");

  return (
    <div className="flex min-h-10 min-w-0 items-center gap-1 px-2 py-1.5 text-ui-caption text-foreground-subtle app-no-drag">
      <button
        ref={triggerRef}
        type="button"
        title={activeProject?.rootPath ?? name}
        aria-label={`${t("vela.selectProject")} · ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen(!open)}
        className="flex min-h-7 min-w-0 max-w-[65%] items-center gap-1.5 rounded-lg px-2 transition-colors hover:bg-hover hover:text-foreground aria-expanded:bg-selected aria-expanded:text-foreground"
      >
        {adding ? <Loader2 className="size-4 shrink-0 motion-safe:animate-spin" /> : <Folder className="size-4 shrink-0" strokeWidth={1.8} />}
        <span className="truncate font-medium text-foreground">{name}</span>
        <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.8} />
      </button>
      <MenuPopover open={open} onClose={() => setOpen(false)} anchorRef={triggerRef} className="w-72 rounded-xl">
        {projects.map((project) => (
          <MenuItem
            key={project.id}
            title={project.rootPath}
            selected={project.id === activeProjectId}
            icon={<Folder strokeWidth={1.8} />}
            onSelect={() => {
              setOpen(false);
              if (project.id !== activeProjectId) void selectProject(project.id);
            }}
          >
            {project.name}
          </MenuItem>
        ))}
        {projects.length > 0 && <MenuSeparator />}
        <MenuItem disabled={adding} onSelect={() => { setOpen(false); void addProject(); }} icon={<FolderPlus strokeWidth={1.8} />}>
          {t("workspaceSidebar.addProject")}
        </MenuItem>
      </MenuPopover>
      {error ? <span role="status" title={error} className="min-w-0 truncate">{error}</span> : result?.branch && (
        <span title={result.branch} className="flex min-w-0 items-center gap-1.5 border-l border-border pl-3 pr-2">
          <GitBranch className="size-3.5 shrink-0" strokeWidth={1.8} />
          <span className="truncate">{result.branch}</span>
        </span>
      )}
    </div>
  );
}

import { t } from "../../i18n/messages.js";
import { ConfirmDialog, PromptDialog } from "../ui/prompt-dialog.js";

/**
 * 侧栏重命名/删除确认框（从 ProjectSidebar 拆出 —— 单文件超出架构 600 行上限）。
 *
 * 状态仍由 ProjectSidebar 持有（renameTarget/deleteTarget/busy），
 * 本组件只是两个对话框的纯渲染装配。
 */

export type SidebarEntityKind = "task" | "project";
export type SidebarRenameTarget =
  | { kind: "task"; id: string; value: string }
  | { kind: "project"; id: string; value: string };
export type SidebarDeleteTarget =
  | { kind: "task"; id: string; label: string }
  | { kind: "project"; id: string; label: string };

export function SidebarRenameDeleteDialogs({
  renameOpen,
  renameTarget,
  busy,
  onRenameCancel,
  onRenameConfirm,
  deleteOpen,
  deleteTarget,
  onDeleteCancel,
  onDeleteConfirm,
}: {
  renameOpen: boolean;
  renameTarget: SidebarRenameTarget | null;
  busy: boolean;
  onRenameCancel(): void;
  onRenameConfirm(value: string): void;
  deleteOpen: boolean;
  deleteTarget: SidebarDeleteTarget | null;
  onDeleteCancel(): void;
  onDeleteConfirm(): void;
}) {
  return (
    <>
      <PromptDialog
        open={renameOpen}
        titleId="sidebar-rename-title"
        title={
          renameTarget?.kind === "project"
            ? t("vela.sidebar.renameProject")
            : t("taskList.rename")
        }
        label={
          renameTarget?.kind === "project"
            ? t("project.name")
            : t("taskList.renamePlaceholder")
        }
        initialValue={renameTarget?.value ?? ""}
        busy={busy}
        onCancel={onRenameCancel}
        onConfirm={onRenameConfirm}
      />

      <ConfirmDialog
        open={deleteOpen}
        titleId="sidebar-delete-title"
        title={
          deleteTarget?.kind === "project"
            ? t("vela.sidebar.removeProjectTitle", { name: deleteTarget.label })
            : t("vela.sidebar.deleteTaskTitle", {
                name: deleteTarget?.label ?? "",
              })
        }
        description={
          deleteTarget?.kind === "project"
            ? t("vela.sidebar.removeProjectDescription")
            : t("vela.sidebar.deleteTaskDescription")
        }
        confirmLabel={
          deleteTarget?.kind === "project"
            ? t("vela.sidebar.removeProject")
            : t("vela.sidebar.deleteTask")
        }
        destructive
        busy={busy}
        onCancel={onDeleteCancel}
        onConfirm={onDeleteConfirm}
      />
    </>
  );
}

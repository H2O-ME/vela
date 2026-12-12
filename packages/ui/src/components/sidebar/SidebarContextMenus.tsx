import {
  Archive,
  Inbox,
  MessageCirclePlus,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import type { Project, Session } from "@vela/shared";
import { MenuItem, MenuSeparator } from "../ui/menu-popover.js";
import { t } from "../../i18n/messages.js";

/**
 * 侧栏右键菜单内容。
 *
 * 与 ZCode `TaskActionMenuContent` / `ProjectNodeContent` 的菜单分组一致：
 * 高频编辑在上，破坏性操作隔一条线放在最后。任务置顶（迁移 0013 起有字段）
 * 照 ZCode 放在重命名之后。
 */
export function TaskContextItems({
  session,
  onRename,
  onTogglePin,
  onArchive,
  onMarkUnread,
  onDelete,
}: {
  session: Session;
  onRename(): void;
  onTogglePin(): void;
  onArchive(): void;
  onMarkUnread(): void;
  onDelete(): void;
}) {
  const running = session.phase === "running" || session.phase === "prewarming";
  return (
    <>
      <MenuItem icon={<Pencil />} onSelect={onRename}>
        {t("taskList.rename")}
      </MenuItem>
      <MenuItem
        icon={session.pinned ? <PinOff /> : <Pin />}
        onSelect={onTogglePin}
      >
        {session.pinned ? t("taskList.unpin") : t("taskList.pin")}
      </MenuItem>
      <MenuItem
        icon={<Archive />}
        disabled={running}
        title={running ? t("taskList.archiveBlockedWhileRunning") : undefined}
        onSelect={onArchive}
      >
        {t("taskList.archive")}
      </MenuItem>
      <MenuItem icon={<Inbox />} onSelect={onMarkUnread}>
        {t("taskList.markAsUnread")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem destructive icon={<Trash2 />} onSelect={onDelete}>
        {t("vela.sidebar.deleteTask")}
      </MenuItem>
    </>
  );
}

export function ProjectContextItems({
  project,
  onCreateTask,
  onRename,
  onTogglePin,
  onRemove,
}: {
  project: Project;
  onCreateTask(): void;
  onRename(): void;
  onTogglePin(): void;
  onRemove(): void;
}) {
  return (
    <>
      <MenuItem icon={<MessageCirclePlus />} onSelect={onCreateTask}>
        {t("taskList.newThread")}
      </MenuItem>
      <MenuItem icon={<Pencil />} onSelect={onRename}>
        {t("vela.sidebar.renameProject")}
      </MenuItem>
      <MenuItem
        icon={project.pinned ? <PinOff /> : <Pin />}
        onSelect={onTogglePin}
      >
        {project.pinned ? t("project.unpin") : t("project.pin")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem destructive icon={<Trash2 />} onSelect={onRemove}>
        {t("vela.sidebar.removeProject")}
      </MenuItem>
    </>
  );
}

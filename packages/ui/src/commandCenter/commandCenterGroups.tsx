import type { ReactNode } from "react";
import type { Session, TurnFileChangeItem } from "@vela/shared";
import { t } from "../i18n/messages.js";
import {
  COMMAND_CENTER_LIMITS,
  type CommandCenterScope,
} from "./commandCenterSearch.js";
import type { CommandCenterCommand } from "./commandCenterCommands.js";
import {
  CommandResultRow,
  FileResultRow,
  SessionResultRow,
} from "./commandCenterRows.js";

/**
 * 命令中心的结果分组（照 ZCode `CommandCenterDialog` 的
 * `renderDefaultSections` / `renderCommandSections` / `renderMoreRow`）。
 *
 * 输出扁平结构而不是 JSX 树：键盘导航需要一份连续索引，渲染也需要同一份
 * 顺序。ZCode 把这层交给 cmdk（`shouldFilter={false}` + `loop`），Vela 没有
 * cmdk，用「分组数组 + 顺序渲染」表达同样的语义。
 */
export type CommandCenterSectionId =
  | "recentChanges"
  | "recentTasks"
  | "commands"
  | "conversations"
  | "files";

export interface CommandCenterFlatRow {
  key: string;
  section: CommandCenterSectionId;
  select: () => void;
  disabled?: boolean;
  node: ReactNode;
}

export interface CommandCenterGroup {
  id: CommandCenterSectionId;
  heading: string | null;
  rows: CommandCenterFlatRow[];
  /** 「查看更多结果」：仅 all 范围且未展开时出现（ZCode renderMoreRow）。 */
  moreCount: number | null;
}

export interface BuildCommandCenterGroupsInput {
  activeScope: CommandCenterScope;
  searchQuery: string;
  hasSearchQuery: boolean;
  expandedSections: ReadonlySet<CommandCenterSectionId>;
  commandsBySection: ReadonlyArray<{
    sectionId: "suggested" | "panels" | "configure";
    rows: ReadonlyArray<{ command: CommandCenterCommand; title: string }>;
  }>;
  conversations: readonly Session[];
  recentTasks: readonly Session[];
  recentChanges: readonly TurnFileChangeItem[];
  files: readonly string[];
  projectNameOf(session: Session): string;
  runCommand(command: CommandCenterCommand): void;
  selectSession(session: Session): void;
  selectFile(relativePath: string): void;
}

export function buildCommandCenterGroups({
  activeScope,
  searchQuery,
  hasSearchQuery,
  expandedSections,
  commandsBySection,
  conversations,
  recentTasks,
  recentChanges,
  files,
  projectNameOf,
  runCommand,
  selectSession,
  selectFile,
}: BuildCommandCenterGroupsInput): CommandCenterGroup[] {
  const groups: CommandCenterGroup[] = [];
  const push = (
    id: CommandCenterSectionId,
    heading: string | null,
    rows: CommandCenterFlatRow[],
  ) => {
    if (rows.length > 0) groups.push({ id, heading, rows, moreCount: null });
  };

  const commandGroups = () => {
    for (const section of commandsBySection) {
      push(
        "commands",
        t(`quickPick.section.${section.sectionId}`),
        section.rows.map(({ command, title }) => ({
          key: `command:${command.id}`,
          section: "commands" as const,
          disabled: command.disabled,
          select: () => runCommand(command),
          node: (
            <CommandResultRow
              command={command}
              title={title}
              query={searchQuery}
            />
          ),
        })),
      );
    }
  };

  if (!hasSearchQuery) {
    // 空查询的上下文区：ZCode 按 scope 决定显示哪几块。
    if (activeScope === "all" || activeScope === "files") {
      push(
        "recentChanges",
        t("commandCenter.section.recentChanges"),
        recentChanges.map((file) => ({
          key: `recent-change:${file.relativePath}`,
          section: "recentChanges" as const,
          select: () => selectFile(file.relativePath),
          node: (
            <FileResultRow
              relativePath={file.relativePath}
              query=""
              trailing={
                <span className="flex items-center gap-1">
                  <span className="text-[var(--color-git-added)]">
                    +{file.additions}
                  </span>
                  <span className="text-[var(--color-git-deleted)]">
                    -{file.deletions}
                  </span>
                </span>
              }
            />
          ),
        })),
      );
    }
    if (activeScope === "all" || activeScope === "conversations") {
      push(
        "recentTasks",
        t("commandCenter.section.recentTasks"),
        recentTasks.map((session) => ({
          key: `recent-task:${session.id}`,
          section: "recentTasks" as const,
          select: () => selectSession(session),
          node: (
            <SessionResultRow
              session={session}
              query=""
              projectName={projectNameOf(session)}
            />
          ),
        })),
      );
    }
    if (activeScope === "all" || activeScope === "commands") commandGroups();
    return groups;
  }

  commandGroups();

  if (activeScope === "all" || activeScope === "conversations") {
    const visible =
      activeScope === "conversations" || expandedSections.has("conversations")
        ? conversations
        : conversations.slice(0, COMMAND_CENTER_LIMITS.section);
    push(
      "conversations",
      t("commandCenter.section.conversations"),
      visible.map((session) => ({
        key: `conversation:${session.id}`,
        section: "conversations" as const,
        select: () => selectSession(session),
        node: (
          <SessionResultRow
            session={session}
            query={searchQuery}
            projectName={projectNameOf(session)}
          />
        ),
      })),
    );
  }

  if (activeScope === "all" || activeScope === "files") {
    const visible =
      activeScope === "files" || expandedSections.has("files")
        ? files
        : files.slice(0, COMMAND_CENTER_LIMITS.section);
    push(
      "files",
      t("commandCenter.section.files"),
      visible.map((relativePath) => ({
        key: `file:${relativePath}`,
        section: "files" as const,
        select: () => selectFile(relativePath),
        node: <FileResultRow relativePath={relativePath} query={searchQuery} />,
      })),
    );
  }

  // 「查看更多」只挂在 all 范围的两个搜索分区上（ZCode activeScope === "all"）。
  for (const group of groups) {
    const total =
      group.id === "conversations"
        ? conversations.length
        : group.id === "files"
          ? files.length
          : 0;
    if (
      activeScope === "all" &&
      total > COMMAND_CENTER_LIMITS.section &&
      !expandedSections.has(group.id)
    ) {
      group.moreCount = total;
    }
  }
  return groups;
}

import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { FileText, Info, Paperclip, SquareSlash } from "lucide-react";
import { t } from "../i18n/messages.js";
import {
  buildFileMentionSuggestions,
  filterFileMentionSuggestions,
} from "../lib/fileMentionSearch.js";
import {
  buildAppSlashCommandSuggestions,
  normalizeSlashCommandValue,
  type AppSlashCommand,
} from "../lib/composerSlashCommands.js";
import {
  extractActivePromptInputTrigger,
  filterPromptInputSuggestions,
  getBestPromptInputSuggestionIndex,
  replaceActivePromptInputToken,
  type PromptInputSuggestionItem,
} from "../lib/promptInputTriggers.js";
import { useWorkspaceFileIndex } from "../lib/useWorkspaceFileIndex.js";
import {
  ComposerSuggestionPanel,
  type ComposerSuggestionOption,
  type ComposerSuggestionSection,
} from "./ComposerSuggestionPanel.js";

/**
 * composer 的「添加上下文 / 文件引用 / 斜杠命令」助手。
 *
 * 结构照 ZCode `ChatPromptActionMenu` + `MentionPlugin` + `SlashCommandPlugin`：
 * - `+` 菜单（action）：预览 workspace 文件，选中即插入 `@路径`；
 * - `@`：输入时实时过滤文件，选中替换活动 token；
 * - `/`：列出 App 层斜杠命令（`AppSlashCommand`），选中即执行并从文本中移除命令 token。
 * 三种面板共用 `ComposerSuggestionPanel`，键盘模型与 ZCode 一致：
 * 上下循环、Enter/Tab 确认、Esc 关闭且消费事件（不再触发"Esc 停止生成"）。
 */

type ComposerAssistMode = "action" | "mention" | "slash";

interface PanelOption {
  id: string;
  label: string;
  description: string;
  icon: ReactNode;
  action: "attach" | "suggestion";
  suggestion?: PromptInputSuggestionItem;
}

export interface ComposerAssist {
  panel: ReactNode;
  openActionMenu(): void;
  close(): void;
  handleTextChange(value: string, cursor: number | null): void;
  handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean;
}

export function useComposerAssist({
  setText,
  textareaRef,
  rootPath,
  slashCommands,
  attachmentAction,
  disabled,
}: {
  setText(value: string): void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  rootPath: string | null;
  slashCommands: readonly AppSlashCommand[];
  /** `+` 菜单「添加」分区里的附件动作（ZCode `attachmentAction` 同构）。 */
  attachmentAction?: { label: string; onSelect(): void };
  disabled: boolean;
}): ComposerAssist {
  const fileIndex = useWorkspaceFileIndex(rootPath);
  const [mode, setMode] = useState<ComposerAssistMode | null>(null);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const fileSuggestions = useMemo(
    () => buildFileMentionSuggestions(fileIndex.files),
    [fileIndex.files],
  );
  const commandSuggestions = useMemo(
    () => buildAppSlashCommandSuggestions(slashCommands),
    [slashCommands],
  );

  const visibleSuggestions = useMemo<PromptInputSuggestionItem[]>(() => {
    if (mode === "slash") {
      return filterPromptInputSuggestions(commandSuggestions, query);
    }
    return filterFileMentionSuggestions(
      fileSuggestions,
      mode === "mention" ? query : "",
    );
  }, [commandSuggestions, fileSuggestions, mode, query]);

  // 面板里的可选行：`+` 菜单最前面是「附件」动作（ZCode `ChatPromptActionMenu`
  // 的 attachmentAction 位置），其余是文件/命令候选。键盘选中序号按这个顺序算。
  const panelOptions = useMemo<PanelOption[]>(() => {
    const list: PanelOption[] = [];
    if (mode === "action" && attachmentAction) {
      list.push({
        id: "attach-files",
        label: attachmentAction.label,
        description: "",
        icon: <Paperclip className="size-4" strokeWidth={1.8} />,
        action: "attach",
      });
    }
    for (const suggestion of visibleSuggestions) {
      list.push({
        id: suggestion.id,
        label: suggestion.label,
        description: suggestion.description,
        icon:
          mode === "slash" ? (
            <SquareSlash className="size-4" strokeWidth={1.8} />
          ) : (
            <FileText className="size-4" strokeWidth={1.8} />
          ),
        action: "suggestion",
        suggestion,
      });
    }
    return list;
  }, [attachmentAction, mode, visibleSuggestions]);

  // 查询/来源变化时把选中项定到最佳匹配（ZCode `getBestPromptInputSuggestionIndex` 同款）。
  useEffect(() => {
    if (mode === null) return;
    setSelectedIndex(
      getBestPromptInputSuggestionIndex(visibleSuggestions, query),
    );
    // visibleSuggestions 由 query 派生；只跟随 query 与 mode 重置，避免文件加载后抢走选中。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, query]);

  function close(): void {
    setMode(null);
    setQuery("");
  }

  // 点击 composer 之外关闭面板（ZCode Popover 的 outside click 行为）。
  // composer 外壳带 `data-composer-shell` 标记：点输入框/工具栏不关闭，
  // 否则"点回输入框继续输入"会把面板误关。
  useEffect(() => {
    if (mode === null) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.("[data-composer-shell]")) return;
      setMode(null);
      setQuery("");
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [mode]);

  function openActionMenu(): void {
    if (disabled) return;
    setMode("action");
    setQuery("");
    setSelectedIndex(0);
  }

  function restoreCursor(cursor: number): void {
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(cursor, cursor);
    });
  }

  function insertFileMention(relativePath: string): void {
    const element = textareaRef.current;
    if (!element) return;
    const value = element.value;
    const start = element.selectionStart;
    const end = element.selectionEnd;
    const before = value.slice(0, start);
    const after = value.slice(end);
    // 光标在一个活动 `@token` 里时替换 token；否则在光标处插入。
    const replacement = replaceActivePromptInputToken(before, after, {
      trigger: "@",
      value: relativePath,
    });
    if (replacement) {
      setText(replacement.text);
      restoreCursor(replacement.cursorOffset);
      return;
    }
    const insert = `@${relativePath} `;
    setText(`${before}${insert}${after}`);
    restoreCursor(before.length + insert.length);
  }

  function runSlashCommand(command: AppSlashCommand): void {
    const element = textareaRef.current;
    // 参数 = 去掉命令 token 之后剩下的草稿（ZCode `/expert <task>` 的提交形态）。
    let args = "";
    if (element) {
      const value = element.value;
      const start = element.selectionStart;
      const before = value.slice(0, start);
      const trigger = extractActivePromptInputTrigger(before);
      if (trigger && trigger.trigger === "/") {
        const tokenStart = before.length - trigger.query.length - 1;
        const remaining = `${before.slice(0, tokenStart)}${value.slice(element.selectionEnd)}`;
        setText(remaining);
        restoreCursor(tokenStart);
        args = remaining.trim();
      } else {
        args = value.trim();
      }
    }
    void command.run(args);
  }

  function selectOption(index: number): void {
    const option = panelOptions[index];
    if (!option) return;
    if (option.action === "attach") {
      close();
      attachmentAction?.onSelect();
      return;
    }
    const suggestion = option.suggestion;
    if (!suggestion) return;
    if (mode === "slash") {
      const command = slashCommands.find(
        (entry) => normalizeSlashCommandValue(entry.value) === suggestion.value,
      );
      if (command) {
        close();
        runSlashCommand(command);
      }
      return;
    }
    close();
    insertFileMention(suggestion.value);
  }

  function handleTextChange(value: string, cursor: number | null): void {
    if (disabled) return;
    const position = cursor ?? value.length;
    const trigger = extractActivePromptInputTrigger(value.slice(0, position));
    if (trigger?.trigger === "@") {
      setMode("mention");
      setQuery(trigger.query);
      return;
    }
    if (trigger?.trigger === "/" && commandSuggestions.length > 0) {
      setMode("slash");
      setQuery(trigger.query);
      return;
    }
    // 普通输入（或离开触发 token）关闭面板。
    if (mode !== null) close();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (mode === null || event.nativeEvent.isComposing) return false;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (panelOptions.length === 0) return false;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setSelectedIndex((current) => {
        for (let step = 1; step <= panelOptions.length; step += 1) {
          const next =
            (current + delta * step + panelOptions.length) %
            panelOptions.length;
          if (!panelOptions[next]) continue;
          return next;
        }
        return current;
      });
      return true;
    }

    if (event.key === "Enter" || event.key === "Tab") {
      if (event.key === "Enter" && event.shiftKey) return false;
      if (panelOptions.length === 0) {
        // 面板开着且没有候选：Enter 不应把半截 token 发出去。
        event.preventDefault();
        close();
        return true;
      }
      event.preventDefault();
      selectOption(selectedIndex);
      return true;
    }

    if (event.key === "Escape") {
      // 消费事件：window 级"Esc 停止生成"会检查 defaultPrevented，不能误停会话。
      event.preventDefault();
      close();
      return true;
    }

    return false;
  }

  function toSectionOption(option: PanelOption): ComposerSuggestionOption {
    return {
      id: option.id,
      label: option.label,
      description: option.description,
      icon: option.icon,
    };
  }

  const attachOptions =
    mode === "action" && attachmentAction
      ? panelOptions
          .filter((option) => option.action === "attach")
          .map(toSectionOption)
      : [];
  const suggestionOptions = panelOptions
    .filter((option) => option.action === "suggestion")
    .map(toSectionOption);

  const sections: ComposerSuggestionSection[] =
    mode === "slash"
      ? [
          {
            id: "commands",
            title: t("chat.slash.commands.title"),
            options: suggestionOptions,
            showHeader: false,
          },
        ]
      : mode === "action"
        ? [
            ...(attachOptions.length > 0
              ? [
                  {
                    id: "add",
                    title: t("chat.composer.addSection"),
                    options: attachOptions,
                    showHeader: false,
                  },
                ]
              : []),
            {
              id: "files",
              title: t("chat.mention.files.title"),
              options: suggestionOptions,
              loading: fileIndex.loading,
              errorText: fileIndex.error,
              showHeader: false,
            },
          ].filter(
            (section) => section.options.length > 0 || section.id === "files",
          )
        : [
            {
              id: "files",
              title: t("chat.mention.files.title"),
              options: suggestionOptions,
              loading: fileIndex.loading,
              errorText: fileIndex.error,
              showHeader: false,
            },
          ];

  const panel =
    mode === null ? null : (
      <ComposerSuggestionPanel
        title={
          mode === "slash"
            ? t("chat.slash.title")
            : mode === "action"
              ? t("chat.composer.actionMenu")
              : t("chat.mention.files.title")
        }
        trigger={mode === "action" ? "+" : mode === "mention" ? "@" : "/"}
        sections={sections}
        selectedIndex={selectedIndex}
        hasActiveQuery={query.trim().length > 0}
        emptyText={
          mode === "slash"
            ? t("chat.slash.emptyResults")
            : t("chat.mention.files.empty")
        }
        onSelect={selectOption}
        footer={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-ui-sm text-[var(--color-foreground-subtle)]">
            <div className="flex shrink-0 items-center gap-1.5">
              <code className="flex size-5 shrink-0 items-center justify-center rounded bg-[var(--color-surface-hover)] font-mono text-[var(--color-foreground)]">
                @
              </code>
              <span>{t("chat.composer.contextShortcut")}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <code className="flex size-5 shrink-0 items-center justify-center rounded bg-[var(--color-surface-hover)] font-mono text-[var(--color-foreground)]">
                /
              </code>
              <span>{t("chat.composer.capabilityShortcut")}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Info className="size-4 shrink-0" strokeWidth={1.8} />
              <span>{t("chat.composer.contextSearchHint")}</span>
            </div>
          </div>
        }
      />
    );

  return {
    panel,
    openActionMenu,
    close,
    handleTextChange,
    handleKeyDown,
  };
}

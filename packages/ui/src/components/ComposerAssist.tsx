import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Info } from "lucide-react";
import { useVelaServices } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import {
  isAppSlashCommandSuggestion,
  normalizeSlashCommandValue,
  type AppSlashCommand,
} from "../lib/composerSlashCommands.js";
import {
  buildSlashCommandSuggestions,
  useWorkspaceSlashCatalog,
} from "../lib/slashCatalog.js";
import {
  extractActivePromptInputTrigger,
  filterPromptInputSuggestions,
  getBestPromptInputSuggestionIndex,
  type PromptInputSuggestionItem,
} from "../lib/promptInputTriggers.js";
import type { MentionEditorHandle } from "./LexicalChatInput.js";
import { buildPanelOptions } from "./composerPanelOptions.js";
import { useWorkspaceFileSearch } from "../lib/useWorkspaceFileSearch.js";
import {
  useSkillsMentionProvider,
  type SkillMentionItem,
} from "../lib/skillsMentionProvider.js";
import { usePluginsMentionProvider } from "../lib/pluginsMentionProvider.js";
import {
  buildFileMentionMarkdown,
  buildSkillMentionMarkdown,
} from "../lib/mentionMarkdown.js";
import {
  ComposerSuggestionPanel,
  type ComposerSuggestionSection,
} from "./ComposerSuggestionPanel.js";
import {
  buildAssistSections,
  type ComposerAssistMode,
  type PanelOption,
} from "./composerAssistSections.js";

/**
 * composer 的「添加上下文 / 文件引用 / 斜杠命令」助手。
 *
 * 结构照 ZCode `ChatPromptActionMenu` + `MentionPlugin` + `SlashCommandPlugin`：
 * - `+` 菜单（action）：预览 workspace 文件，选中即插入 `@路径`；
 * - `@`：输入时向服务端搜索文件，选中替换活动 token；
 * - `/`：列出 App 层斜杠命令（`AppSlashCommand`），选中即执行并从文本中移除命令 token。
 * 三种面板共用 `ComposerSuggestionPanel`，键盘模型与 ZCode 一致：
 * 上下循环、Enter/Tab 确认、Esc 关闭且消费事件（不再触发"Esc 停止生成"）。
 *
 * 文件候选来自服务端 `searchWorkspaceFiles`（见 `useWorkspaceFileSearch`），
 * 客户端不再自己过滤：旧实现拿的是被 4000 条上限截断的样本，靠后的文件
 * 根本不在候选里。
 */

function resolvePanelSelection(options: PanelOption[], query: string, selectedId: string | null): number {
  const activeIndex = options.findIndex((item) => item.id === selectedId && !item.plugin?.disabled);
  if (activeIndex >= 0) return activeIndex;
  const selectable = options.filter((item) => !item.plugin?.disabled);
  if (!selectable.length) return -1;
  const best = getBestPromptInputSuggestionIndex(selectable.map((item) => item.suggestion ?? {
    id: item.id,
    trigger: "@" as const,
    value: item.label,
    label: item.plugin?.displayLabel ?? item.label,
    description: item.description,
  }), query);
  return options.indexOf(selectable[best]!);
}

export interface ComposerAssist {
  panel: ReactNode;
  openActionMenu(): void;
  close(): void;
  handleTextChange(value: string, cursor: number | null): void;
  onPanelArrow(delta: 1 | -1): boolean;
  onPanelConfirm(): boolean;
  onPanelEscape(): boolean;
}

export function useComposerAssist({
  setText,
  editorRef,
  rootPath,
  projectId,
  slashCommands,
  attachmentAction,
  disabled,
}: {
  setText(value: string): void;
  editorRef: RefObject<MentionEditorHandle | null>;
  rootPath: string | null;
  /** 当前项目 id（命令目录按 project 拉 presentation）；草稿无项目时为 null。 */
  projectId: string | null;
  slashCommands: readonly AppSlashCommand[];
  /** `+` 菜单「添加」分区里的附件动作（ZCode `attachmentAction` 同构）。 */
  attachmentAction?: { label: string; onSelect(): void };
  disabled: boolean;
}): ComposerAssist {
  const { skillsService, subagentsService, projectService, pluginsService } =
    useVelaServices();
  const [mode, setMode] = useState<ComposerAssistMode | null>(null);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 只有面板开着时才搜索（ZCode provider 的 `enabled` 同语义）。
  const active = mode !== null && !disabled;
  const fileSearch = useWorkspaceFileSearch(rootPath, query, active && mode !== "slash");
  // 技能 provider（ZCode `useSkillsMentionProvider`）：@ 与 / 面板打开时拉取。
  const skillSearch = useSkillsMentionProvider({
    workspacePath: rootPath,
    query,
    enabled: active && (mode === "mention" || mode === "slash"),
    skillsService,
  });
  // 插件 provider（ZCode `usePluginsMentionProvider`）：只在 @ 面板打开时拉
  // Host 引用目录（已启用插件的只读投影），面板关闭不发请求。
  const pluginSearch = usePluginsMentionProvider({
    workspacePath: rootPath,
    query,
    enabled: active && mode === "mention",
    conflictReason: t("chat.mention.plugins.conflict"),
    pluginsService,
  });
  // 命令目录（Host workspace presentation）：只在 / 面板打开时拉。
  const catalog = useWorkspaceSlashCatalog({
    projectId,
    enabled: active && mode === "slash",
    projectService,
  });
  // 子代理清单（/ 面板第三组）：与技能同开同关。
  const [subagentItems, setSubagentItems] = useState<
    { name: string; description: string }[]
  >([]);
  useEffect(() => {
    if (!active || mode !== "slash" || !rootPath) {
      setSubagentItems([]);
      return;
    }
    let cancelled = false;
    void subagentsService
      .list({ workspacePath: rootPath })
      .then((result) => {
        if (cancelled) return;
        setSubagentItems(
          result.agents
            .filter((agent) => agent.enabled)
            .map((agent) => ({ name: agent.name, description: agent.description })),
        );
      })
      .catch(() => {
        if (!cancelled) setSubagentItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [active, mode, rootPath, subagentsService]);

  // 命令目录在 Host（catalog 优先），App 命令追加其后且同名不遮蔽。
  const commandSuggestions = useMemo(
    () =>
      buildSlashCommandSuggestions({
        catalog: catalog.commands,
        appCommands: slashCommands,
      }),
    [catalog.commands, slashCommands],
  );

  // `+` 菜单不发送 query（ZCode 传空串），展示预览条数。
  const fileSuggestions = useMemo<PromptInputSuggestionItem[]>(
    () =>
      fileSearch.files.map((relativePath) => ({
        id: `file:${relativePath}`,
        trigger: "@",
        value: relativePath,
        label: relativePath.slice(relativePath.lastIndexOf("/") + 1),
        description: relativePath,
      })),
    [fileSearch.files],
  );

  const visibleSuggestions = useMemo<PromptInputSuggestionItem[]>(() => {
    if (mode === "slash") {
      return filterPromptInputSuggestions(commandSuggestions, query);
    }
    return fileSuggestions;
  }, [commandSuggestions, fileSuggestions, mode, query]);

  // Slash 三组各自过滤（ZCode `filtered*Suggestions` 同分工）：展示顺序固定，
  // 但键盘默认选中按全局最佳算（见下方 effect），不被分组顺序绑架。
  const filteredSkillSuggestions = useMemo<PromptInputSuggestionItem[]>(() => {
    if (mode !== "slash") return [];
    return skillSearch.items.map((skill) => ({
      id: `skill-slash:${skill.id}`,
      trigger: "/" as const,
      value: skill.name,
      label: `$${skill.name}`,
      description: skill.description,
      keywords: ["skill", "skills", skill.name, skill.description],
    }));
  }, [mode, skillSearch.items]);
  const filteredSubagentSuggestions = useMemo<PromptInputSuggestionItem[]>(() => {
    if (mode !== "slash") return [];
    return subagentItems.map((item) => ({
      id: `subagent-slash:${item.name}`,
      trigger: "/" as const,
      value: item.name,
      label: item.name,
      description: item.description,
      keywords: [item.name, item.description, "subagent", "agent"],
    }));
  }, [mode, subagentItems]);

  // 面板里的可选行：`+` 菜单最前面是「附件」动作（ZCode `ChatPromptActionMenu`
  // 的 attachmentAction 位置），其余是文件/命令候选。键盘选中序号按这个顺序算。
  const panelOptions = useMemo<PanelOption[]>(() => mode === null ? [] : buildPanelOptions({
    mode,
    attachmentAction,
    visibleSuggestions,
    filteredSkillSuggestions,
    filteredSubagentSuggestions,
    query,
    skillItems: skillSearch.items,
    pluginItems: pluginSearch.items,
  }).filter((option) => {
    // 加载期间显示骨架，不能把隐藏的旧候选保留在键盘序号池里。
    if (option.plugin) return !pluginSearch.loading && !pluginSearch.error;
    if (option.skill || option.group === "skills") return !skillSearch.loading && !skillSearch.error;
    return option.suggestion?.trigger !== "@" || (!fileSearch.loading && !fileSearch.error);
  }), [
    fileSearch.loading,
    fileSearch.error,
    pluginSearch.loading,
    pluginSearch.error,
    skillSearch.loading,
    skillSearch.error,
    attachmentAction,
    filteredSkillSuggestions,
    filteredSubagentSuggestions,
    mode,
    pluginSearch.items,
    query,
    skillSearch.items,
    visibleSuggestions,
  ]);

  // 用户移动过后按 id 保留选中项。异步来源插入、禁用项占位都不能改变确认目标。
  const selectedIndex = resolvePanelSelection(panelOptions, query, selectedId);

  function close(): void {
    setMode(null);
    setQuery("");
    setSelectedId(null);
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
    setSelectedId(null);
  }

  // Lexical 插入必须走编辑器命令面：删除活动 token 后插入节点 + 空格，
  // 并用 editor.focus() 恢复面板鼠标点击后的选区（ZCode MentionPlugin 同序）。
  const focusEditor = useCallback((): void => {
    requestAnimationFrame(() => editorRef.current?.focusAtEnd());
  }, [editorRef]);

  function insertFileMention(relativePath: string): void {
    const editor = editorRef.current;
    if (!editor) return;
    const isDirectory = relativePath.endsWith("/");
    const fileLabel = relativePath.slice(relativePath.lastIndexOf("/") + 1).replace(/\/$/, "") || relativePath;
    const markdown = buildFileMentionMarkdown(relativePath, fileLabel, isDirectory ? "directory" : "file");
    editor.insertMention(
      isDirectory
        ? { type: "directory", label: fileLabel }
        : { type: "file", label: fileLabel, href: relativePath },
      markdown,
      [fileLabel, relativePath],
    );
    focusEditor();
  }

  function insertSkillMention(skill: SkillMentionItem): void {
    const editor = editorRef.current;
    if (!editor) return;
    editor.insertMention(
      { type: "skill", label: skill.name },
      buildSkillMentionMarkdown(skill.name, skill.path),
      [skill.name, `$${skill.name}`],
    );
    focusEditor();
  }

  function runSlashCommand(command: AppSlashCommand): void {
    const editor = editorRef.current;
    let args = "";
    const cut = editor?.cutSlashToken();
    if (cut) {
      setText(cut.remaining);
      args = cut.args;
      requestAnimationFrame(() => {
        editorRef.current?.setCursor(cut.startDisplay);
        editorRef.current?.focusAtEnd();
      });
    }
    void command.run(args);
  }

  /**
   * 插入插件引用 token（`@name` mention 节点）。
   * ZCode canonical 是 `[@name](plugin://id)` 且运行时解析 plugin://；
   * Vela 运行时未接 plugin:// 解析，因此仍用内联 `@name` 形态，
   * 但必须走节点层，否则发送后气泡无法显示图标。
   */
  function insertMentionToken(name: string): void {
    const editor = editorRef.current;
    if (!editor) return;
    editor.insertMention({ type: "mention", label: name }, `@${name}`, [name]);
    focusEditor();
  }

  function insertSlashToken(prefix: "/" | "@", value: string): void {
    const editor = editorRef.current;
    if (!editor) return;
    if (prefix === "/") {
      editor.insertMention({ type: "command", label: value }, `/${value}`, [value]);
    } else {
      editor.insertMention({ type: "mention", label: value }, `@${value}`, [value]);
    }
    focusEditor();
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
    if (option.skill) {
      close();
      insertSkillMention(option.skill);
      return;
    }
    if (option.subagentName) {
      close();
      insertSlashToken("@", option.subagentName);
      return;
    }
    if (option.plugin) {
      // 冲突插件 fail closed（面板层 disabled 已挡点击；键盘路径同样挡住）。
      if (option.plugin.disabled) return;
      close();
      insertMentionToken(option.plugin.name);
      return;
    }
    if (!suggestion) return;
    if (mode === "slash") {
      // App 命令：选中即执行本地动作（ZCode `applySuggestion` 的 isAppCommand 分支）。
      if (isAppSlashCommandSuggestion(suggestion)) {
        const command = slashCommands.find(
          (entry) => normalizeSlashCommandValue(entry.value) === suggestion.value,
        );
        if (command) {
          close();
          runSlashCommand(command);
        }
        return;
      }
      // 目录命令与技能：插入 token，本轮提交时由 Host 分发/展开。
      close();
      insertSlashToken("/", suggestion.value);
      return;
    }
    close();
    insertFileMention(suggestion.value);
  }

  // Esc 关闭后面板不能在同一次输入里立刻重弹（ZCode
  // `dismissedSignatureRef` 同语义）：签名 = 触发符 + query，
  // 签名不变时 handleTextChange 跳过重开，query 变化后才允许。
  const dismissedSignatureRef = useRef<string | null>(null);

  function handleTextChange(value: string, cursor: number | null): void {
    if (disabled) return;
    const position = cursor ?? value.length;
    const trigger = extractActivePromptInputTrigger(value.slice(0, position));
    if (!trigger && mode === null) {
      dismissedSignatureRef.current = null;
      return;
    }
    if (trigger?.query !== query || trigger?.trigger !== (mode === "mention" ? "@" : "/")) {
      setSelectedId(null);
    }
    if (trigger?.trigger !== "/" || dismissedSignatureRef.current !== `/${trigger.query}`) {
      dismissedSignatureRef.current = null;
    }
    if (trigger?.trigger === "@") {
      setMode("mention");
      setQuery(trigger.query);
      return;
    }
    if (trigger?.trigger === "/") {
      const signature = `/${trigger.query}`;
      if (dismissedSignatureRef.current === signature) return;
      // 目录和子代理依赖 slash 模式才能加载，首次触发不能等待它们已有结果。
      setMode("slash");
      setQuery(trigger.query);
      return;
    }
    // 普通输入（或离开触发 token）关闭面板。
    if (mode !== null) close();
  }

  // Lexical 命令层回调（EditorBridge 以 CRITICAL 优先级拦截 Arrow/Enter/Tab/Esc）：
  // 返回 true 表示已消费，不得再落到光标移动、历史回溯或 Enter 发送。
  const onPanelArrow = useCallback((delta: 1 | -1): boolean => {
    if (mode === null || panelOptions.length === 0) return false;
    for (let step = 1; step <= panelOptions.length; step += 1) {
      const next = panelOptions[(selectedIndex + delta * step + panelOptions.length) % panelOptions.length];
      if (next && !next.plugin?.disabled) {
        setSelectedId(next.id);
        break;
      }
    }
    return true;
  }, [mode, panelOptions, selectedIndex]);

  const onPanelConfirm = useCallback((): boolean => {
    if (mode === null) return false;
    if (selectedIndex < 0) {
      // 无结果或所有候选均禁用，不能把半截 token 发出去。
      close();
      return true;
    }
    selectOption(selectedIndex);
    return true;
  }, [mode, selectedIndex, panelOptions, slashCommands, attachmentAction]);

  const onPanelEscape = useCallback((): boolean => {
    if (mode === null) return false;
    // 写 dismissed 签名：同签名输入不再立刻重弹（ZCode dismissedSignatureRef）。
    // Lexical 层已 preventDefault，窗口级 Esc 停止生成不会误触发。
    dismissedSignatureRef.current = mode === "slash" ? `/${query}` : mode === "mention" ? `@${query}` : null;
    close();
    return true;
  }, [mode, query]);

  const sections: ComposerSuggestionSection[] = mode === null ? [] : buildAssistSections({
    mode: mode ?? "mention",
    panelOptions,
    hasAttachmentAction: Boolean(attachmentAction),
    catalogEmpty: catalog.commands.length === 0,
    fileSearch: { loading: fileSearch.loading, error: fileSearch.error },
    skillSearch: { loading: skillSearch.loading, error: skillSearch.error },
    pluginSearch: { loading: pluginSearch.loading, error: pluginSearch.error },
  });

  const panel =
    mode === null ? null : (
      <ComposerSuggestionPanel
        title={
          mode === "slash" ? t("chat.slash.title") : t("chat.mention.title")
        }
        trigger={mode === "action" ? "+" : mode === "mention" ? "@" : "/"}
        sections={sections}
        selectedIndex={selectedIndex}
        selectionScope={`${mode}:${query}`}
        hasActiveQuery={mode !== "action" && query.trim().length > 0}
        listMaxHeight={mode === "action" ? "min(24rem, max(8rem, calc(100dvh - 20rem)))" : "min(14rem, 36dvh)"}
        emptyText={
          mode === "slash"
            ? t("chat.slash.emptyResults")
            : t("chat.mention.emptyResults")
        }
        onSelect={selectOption}
        footer={mode === "action" && (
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
        )}
      />
    );

  return {
    panel,
    openActionMenu,
    close,
    handleTextChange,
    onPanelArrow,
    onPanelConfirm,
    onPanelEscape,
  };
}

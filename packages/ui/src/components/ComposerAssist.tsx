import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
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
import { applyInsert, cutSlashToken } from "./composerInsert.js";
import { buildPanelOptions } from "./composerPanelOptions.js";
import { useWorkspaceFileSearch } from "../lib/useWorkspaceFileSearch.js";
import {
  useSkillsMentionProvider,
  type SkillMentionItem,
} from "../lib/skillsMentionProvider.js";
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
  projectId,
  slashCommands,
  attachmentAction,
  disabled,
}: {
  setText(value: string): void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  rootPath: string | null;
  /** 当前项目 id（命令目录按 project 拉 presentation）；草稿无项目时为 null。 */
  projectId: string | null;
  slashCommands: readonly AppSlashCommand[];
  /** `+` 菜单「添加」分区里的附件动作（ZCode `attachmentAction` 同构）。 */
  attachmentAction?: { label: string; onSelect(): void };
  disabled: boolean;
}): ComposerAssist {
  const { skillsService, subagentsService, projectService } = useVelaServices();
  const [mode, setMode] = useState<ComposerAssistMode | null>(null);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  // 只有面板开着时才搜索（ZCode provider 的 `enabled` 同语义）。
  const active = mode !== null && !disabled;
  const fileSearch = useWorkspaceFileSearch(rootPath, query, active);
  // 技能 provider（ZCode `useSkillsMentionProvider`）：@ 与 / 面板打开时拉取。
  const skillSearch = useSkillsMentionProvider({
    workspacePath: rootPath,
    query,
    enabled: active && (mode === "mention" || mode === "slash"),
    skillsService,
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
  const filteredSlashSuggestions = useMemo(
    () => [
      ...visibleSuggestions,
      ...filterPromptInputSuggestions(filteredSkillSuggestions, query),
      ...filterPromptInputSuggestions(filteredSubagentSuggestions, query),
    ],
    [filteredSkillSuggestions, filteredSubagentSuggestions, query, visibleSuggestions],
  );

  // 面板里的可选行：`+` 菜单最前面是「附件」动作（ZCode `ChatPromptActionMenu`
  // 的 attachmentAction 位置），其余是文件/命令候选。键盘选中序号按这个顺序算。
  const panelOptions = useMemo<PanelOption[]>(() => buildPanelOptions({
    mode,
    attachmentAction,
    visibleSuggestions,
    filteredSkillSuggestions,
    filteredSubagentSuggestions,
    query,
    skillItems: skillSearch.items,
  }), [
    attachmentAction,
    filteredSkillSuggestions,
    filteredSubagentSuggestions,
    mode,
    query,
    skillSearch.items,
    visibleSuggestions,
  ]);

  // 查询/来源变化时把选中项定到全局最佳匹配（ZCode
  // `getBestPromptInputSuggestionIndex(filteredSuggestions)` 同款）：
  // 分组顺序不变，但键盘默认选中不固定落在第一个分组——例如子代理名
  // 是最佳匹配时，默认选中应落在子代理组而不是命令组的弱匹配上。
  useEffect(() => {
    if (mode === null) return;
    const pool =
      mode === "slash"
        ? filteredSlashSuggestions
        : mode === "mention"
          ? [
              ...visibleSuggestions,
              ...skillSearch.items.map((skill) => ({
                id: skill.id,
                trigger: "/" as const,
                value: skill.name,
                label: skill.name,
                description: skill.description,
              })),
            ]
          : visibleSuggestions;
    setSelectedIndex(getBestPromptInputSuggestionIndex(pool, query));
    // 只跟随 query 与 mode 重置，避免数据源加载后抢走选中。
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
    const fileLabel = relativePath.slice(relativePath.lastIndexOf("/") + 1);
    const markdown = buildFileMentionMarkdown(relativePath, fileLabel);
    const next = applyInsert({
      ctx: { value: element.value, selectionStart: element.selectionStart, selectionEnd: element.selectionEnd },
      trigger: "@",
      value: markdown,
    });
    setText(next.text);
    restoreCursor(next.cursorOffset);
  }

  function insertSkillMention(skill: SkillMentionItem): void {
    const element = textareaRef.current;
    if (!element) return;
    const markdown = buildSkillMentionMarkdown(skill.name, skill.path);
    const next = applyInsert({
      ctx: { value: element.value, selectionStart: element.selectionStart, selectionEnd: element.selectionEnd },
      trigger: "@",
      value: markdown,
    });
    setText(next.text);
    restoreCursor(next.cursorOffset);
  }

  function runSlashCommand(command: AppSlashCommand): void {
    const element = textareaRef.current;
    let args = "";
    if (element) {
      const cut = cutSlashToken({
        ctx: { value: element.value, selectionStart: element.selectionStart, selectionEnd: element.selectionEnd },
      });
      setText(cut.remaining);
      restoreCursor(cut.tokenStart);
      args = cut.args;
    }
    void command.run(args);
  }

  function insertSlashToken(trigger: "/" | "@" | "$", value: string): void {
    const element = textareaRef.current;
    if (!element) return;
    const next = applyInsert({
      ctx: { value: element.value, selectionStart: element.selectionStart, selectionEnd: element.selectionEnd },
      trigger: trigger === "$" ? "/" : trigger,
      value: trigger === "$" ? `$${value}` : value,
    });
    setText(next.text);
    restoreCursor(next.cursorOffset);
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
      insertSlashToken("/", option.subagentName);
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
    if (trigger?.trigger === "@") {
      setMode("mention");
      setQuery(trigger.query);
      return;
    }
    if (trigger?.trigger === "/") {
      const signature = `/${trigger.query}`;
      if (dismissedSignatureRef.current === signature) return;
      if (
        commandSuggestions.length > 0 ||
        filteredSkillSuggestions.length > 0 ||
        filteredSubagentSuggestions.length > 0 ||
        catalog.loading
      ) {
        setMode("slash");
        setQuery(trigger.query);
      }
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
      // 写 dismissed 签名：同签名输入不再立刻重弹（ZCode dismissedSignatureRef）。
      event.preventDefault();
      dismissedSignatureRef.current = mode === "slash" ? `/${query}` : null;
      close();
      return true;
    }

    return false;
  }

  const sections: ComposerSuggestionSection[] = buildAssistSections({
    mode: mode ?? "mention",
    panelOptions,
    hasAttachmentAction: Boolean(attachmentAction),
    catalogEmpty: catalog.commands.length === 0,
    fileSearch: { loading: fileSearch.loading, error: fileSearch.error },
    skillSearch: { loading: skillSearch.loading, error: skillSearch.error },
  });

  const panel =
    mode === null ? null : (
      <ComposerSuggestionPanel
        title={
          mode === "slash" ? t("chat.slash.title") : t("chat.mention.title")
        }
        // ZCode `MentionPlugin` 的 panelDescription：空 query 时提示可搜索，
        // 有 query 时不显示（footer 已经收起）。
        description={
          mode === "mention" && query.trim().length === 0
            ? t("chat.mention.searchHint")
            : undefined
        }
        trigger={mode === "action" ? "+" : mode === "mention" ? "@" : "/"}
        sections={sections}
        selectedIndex={selectedIndex}
        hasActiveQuery={mode !== "action" && query.trim().length > 0}
        // `+` 菜单挂在 composer 上沿，高度受可用视口限制（ZCode 用
        // `--radix-popover-content-available-height` 算，Vela 无 Radix，
        // 用视口高度减去 dock 占位近似同一条曲线）。
        listMaxHeight={
          mode === "action"
            ? "min(24rem, max(8rem, calc(100vh - 20rem)))"
            : undefined
        }
        emptyText={
          mode === "slash"
            ? t("chat.slash.emptyResults")
            : t("chat.mention.emptyResults")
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

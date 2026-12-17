// ZCode LexicalChatInput 的宿主化入口（Vela 裁剪版）。
//
// 与 ZCode 的对应关系：
// - 编辑器值即草稿值；PromptMentionNode 内部保存 canonical Markdown，
//   通过 $getPromptMarkdown() 输出，复制/剪切/发送始终使用原文；
// - MentionEditorHandle 是 Composer/ComposerAssist 的唯一编辑器命令面，
//   不再让 React 层持有 textarea selectionStart 之类的 DOM 状态；
// - 面板键盘由 EditorBridge 以 COMMAND_PRIORITY_CRITICAL 拦截
//   （ZCode SlashCommandPlugin/MentionPlugin 的 KEY_*_COMMAND 同构），
//   Arrow/Enter/Tab/Esc 优先于 Lexical 默认行为与 Enter 发送。
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createTextNode, $getRoot, $getSelection, $isRangeSelection, $isTextNode,
  CLEAR_HISTORY_COMMAND,
  COMMAND_PRIORITY_CRITICAL, COMMAND_PRIORITY_HIGH,
  COPY_COMMAND, CUT_COMMAND, KEY_ARROW_DOWN_COMMAND, KEY_ARROW_UP_COMMAND, KEY_BACKSPACE_COMMAND,
  KEY_ENTER_COMMAND, KEY_ESCAPE_COMMAND, KEY_TAB_COMMAND, PASTE_COMMAND,
  type LexicalEditor,
} from "lexical";
import { useEffect, useImperativeHandle, useRef, type Ref, type RefObject } from "react";
import type { PromptMention } from "../lib/mentionChip.js";
import {
  extractActivePromptInputTrigger,
  getActivePromptInputTokenTailLength,
} from "../lib/promptInputTriggers.js";
import { logger } from "../lib/logger.js";
import { $isPromptMentionNode, PromptMentionNode } from "./PromptMentionNode.js";
import {
  $getAtomicPromptSelection, $getPromptSelectionMarkdown,
} from "./promptSerialization.js";
import {
  $activeTokenRange, $canonicalText, $deleteDisplayRange, $displayCursor, $displayLength,
  $insertMentionAtCursor, $paragraphCanonicalText, $paragraphDisplayText, $paragraphs,
  $resolveAnchor, $setCursor, $setDisplayCursor, $setEditorText,
} from "./lexicalParagraph.js";

export interface MentionEditorHandle {
  focusAtEnd(): void;
  setText(value: string): void;
  /** 断开撤销历史（跨作用域回填草稿前调用，照 ZCode clearHistory）。 */
  clearHistory(): void;
  insertMention(part: PromptMention, markdown: string, candidates: readonly string[]): boolean;
  cutSlashToken(): { remaining: string; startDisplay: number; args: string } | null;
  getText(): string;
  getCursor(): number | null;
  setCursor(displayOffset: number): void;
  isAtStart(): boolean;
  isAtEnd(): boolean;
}

export interface MentionEditorPanelCallbacks {
  /** 面板打开时 Arrow 移动选中项；返回 true 表示已消费，不得落到光标移动或历史。 */
  onPanelArrow(delta: 1 | -1): boolean;
  /** 面板打开时 Enter/Tab 确认；无选中项时返回 true 表示已拦截，不得发送或切焦。 */
  onPanelConfirm(): boolean;
  /** 面板打开时 Esc 关闭；必须消费，阻止窗口级 Esc 停止生成。 */
  onPanelEscape(): boolean;
  /** 面板关闭时 ArrowUp/ArrowDown 的输入历史回溯接管点。 */
  onHistoryArrow(direction: "up" | "down"): boolean;
}

/** 程序化整篇写入（setText/外部同步/插入 mention）的更新标签：与 ZCode
 *  PROGRAMMATIC_UPDATE_TAG 同语义。注意 ZCode 的发布监听对带此标签的更新
 *  照常发布正文（resolveTextContentPublication 只看文本是否变化），标签只
 *  用来排除「用户输入开始」这类副作用标记。Vela 此前误把标签当成「不发布」，
 *  面板选中插入的 /goal 节点带标签发出后被发布监听吞掉，store 草稿停留
 *  旧值，首发建出空会话后又被作用域校验拦下——新对话 /goal 黑屏的根源。 */
export const PROGRAMMATIC_UPDATE_TAG = "vela-programmatic";

export const MentionEditor = (props: {
  value: string;
  disabled: boolean;
  placeholder: string;
  className?: string;
  onChange(value: string, cursor: number | null): void;
  onEnter(startNow: boolean): boolean;
  onPasteFiles(files: File[]): boolean;
  onPanelArrow?(delta: 1 | -1): boolean;
  onPanelConfirm?(): boolean;
  onPanelEscape?(): boolean;
  onHistoryArrow?(direction: "up" | "down"): boolean;
  composerRef: Ref<MentionEditorHandle>;
}) => {
  const editorRef = useRef<LexicalEditor | null>(null);
  const valueRef = useRef(props.value);
  const callbacksRef = useRef<EditorCallbacks>({
    onChange: props.onChange,
    onEnter: props.onEnter,
    onPasteFiles: props.onPasteFiles,
    onPanelArrow: props.onPanelArrow,
    onPanelConfirm: props.onPanelConfirm,
    onPanelEscape: props.onPanelEscape,
    onHistoryArrow: props.onHistoryArrow,
  });
  callbacksRef.current = {
    onChange: props.onChange,
    onEnter: props.onEnter,
    onPasteFiles: props.onPasteFiles,
    onPanelArrow: props.onPanelArrow,
    onPanelConfirm: props.onPanelConfirm,
    onPanelEscape: props.onPanelEscape,
    onHistoryArrow: props.onHistoryArrow,
  };
  // 不要在 render 期写 valueRef：render 的 prop 可能落后于编辑器刚发布的
  // canonical。无条件 `valueRef.current = props.value` 会让同步 effect
  // 分不清「编辑器刚写、prop 尚未追上」与「外部真改了值（发送清空）」，
  // 每次击键都被误判成外部更新而整篇重建（光标跳动），发送清空则被
  // 误判成自身写入而保留旧草稿——残留草稿的根源。valueRef 只能由
  // 发布监听与同步 effect 在事务边界内维护。

  const initialConfig = {
    namespace: "vela-composer",
    nodes: [PromptMentionNode],
    onError: (error: Error) => {
      // 照 ZCode LexicalChatInput：编辑器错误只记录，不重新抛出。
      // 若在这里 throw，插入 /goal 节点、恢复带 mention 的草稿等事务错误会
      // 直接冒泡到 workspace-chat 的 React 错误边界，整块对话区被替换成白屏。
      logger.error("[LexicalChatInput] editor error:", error);
    },
    editable: !props.disabled,
    theme: { paragraph: "m-0" },
  };

  useImperativeHandle(props.composerRef, () => ({
    focusAtEnd: () => {
      editorRef.current?.focus(() => { $getRoot().selectEnd(); }, { defaultSelection: "rootEnd" });
    },
    clearHistory: () => {
      editorRef.current?.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
    },
    setText: (next) => {
      valueRef.current = next;
      callbacksRef.current?.onChange(next, null);
      editorRef.current?.update(() => $setEditorText(next), { discrete: true, tag: PROGRAMMATIC_UPDATE_TAG });
    },
    insertMention: (part, markdown, candidates) => {
      const editor = editorRef.current;
      if (!editor) return false;
      let inserted = false;
      editor.update(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
        const range = $activeTokenRange(selection, candidates);
        if (!range) return;
        $deleteDisplayRange(range.paragraphIndex, range.displayStart, range.displayEnd);
        $setDisplayCursor(range.paragraphIndex, range.displayStart);
        $insertMentionAtCursor(part, markdown);
        inserted = true;
      }, { discrete: true, tag: PROGRAMMATIC_UPDATE_TAG });
      return inserted;
    },
    cutSlashToken: () => {
      const editor = editorRef.current;
      if (!editor) return null;
      let result: ReturnType<MentionEditorHandle["cutSlashToken"]> = null;
      editor.update(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
        const resolved = $resolveAnchor(selection);
        if (!resolved) return;
        const beforeDisplay = $paragraphDisplayText(resolved.paragraphIndex).slice(0, resolved.offset);
        const active = extractActivePromptInputTrigger(beforeDisplay);
        if (!active || active.trigger !== "/") return;
        const afterDisplay = $paragraphDisplayText(resolved.paragraphIndex).slice(resolved.offset);
        const tail = getActivePromptInputTokenTailLength(active, afterDisplay, active.query);
        const displayStart = resolved.offset - active.query.length - 1;
        const displayEnd = resolved.offset + tail;
        const canonicalBefore = $paragraphCanonicalText(resolved.paragraphIndex);
        const canonicalStart = beforeDisplay.length - active.query.length - 1;
        const canonicalEnd = canonicalStart + active.query.length + 1 + tail;
        const argsInParagraph = canonicalBefore.slice(canonicalEnd).trim();
        const canonicalParagraphs = $paragraphs().map((_, index) => $paragraphCanonicalText(index));
        const remainingParagraph = canonicalBefore.slice(0, canonicalStart) + canonicalBefore.slice(canonicalEnd);
        const beforeParagraphs = canonicalParagraphs.slice(0, resolved.paragraphIndex).join("\n\n");
        const afterParagraphs = canonicalParagraphs.slice(resolved.paragraphIndex + 1).join("\n\n");
        const remaining = [beforeParagraphs, remainingParagraph, afterParagraphs]
          .filter((part, index, parts) => !(part === "" && index > 0 && index < parts.length - 1 && beforeParagraphs !== ""))
          .join("\n\n")
          .replace(/\n{3,}/g, "\n\n");
        result = {
          remaining,
          startDisplay: (() => {
            let offset = displayStart;
            for (let index = 0; index < resolved.paragraphIndex; index += 1) {
              offset += $paragraphs()[index]!.getTextContent().length + 1;
            }
            return offset;
          })(),
          args: argsInParagraph,
        };
        $deleteDisplayRange(resolved.paragraphIndex, displayStart, displayEnd);
        $setDisplayCursor(resolved.paragraphIndex, displayStart);
      }, { discrete: true, tag: PROGRAMMATIC_UPDATE_TAG });
      return result;
    },
    getText: () => editorRef.current?.getEditorState().read(() => $canonicalText()) ?? valueRef.current,
    getCursor: () => editorRef.current?.getEditorState().read(() => $displayCursor()) ?? null,
    setCursor: (displayOffset) => editorRef.current?.update(() => $setCursor(displayOffset), { discrete: true }),
    isAtStart: () => editorRef.current?.getEditorState().read(() => $displayCursor() === 0) ?? false,
    isAtEnd: () => {
      const editor = editorRef.current;
      if (!editor) return false;
      return editor.getEditorState().read(() => {
        const cursor = $displayCursor();
        return cursor !== null && cursor === $displayLength();
      });
    },
  }), []);

  return (
    <LexicalComposer initialConfig={initialConfig}>
      <EditorBridge
        value={props.value}
        disabled={props.disabled}
        placeholder={props.placeholder}
        className={props.className}
        editorRef={editorRef}
        valueRef={valueRef}
        callbacksRef={callbacksRef}
      />
    </LexicalComposer>
  );
};

interface EditorCallbacks {
  onChange(value: string, cursor: number | null): void;
  onEnter(startNow: boolean): boolean;
  onPasteFiles(files: File[]): boolean;
  onPanelArrow?(delta: 1 | -1): boolean;
  onPanelConfirm?(): boolean;
  onPanelEscape?(): boolean;
  onHistoryArrow?(direction: "up" | "down"): boolean;
}

function EditorBridge(props: {
  value: string;
  disabled: boolean;
  placeholder: string;
  className?: string;
  editorRef: RefObject<LexicalEditor | null>;
  valueRef: RefObject<string>;
  callbacksRef: RefObject<EditorCallbacks>;
}) {
  const [editor] = useLexicalComposerContext();
  props.editorRef.current = editor;

  useEffect(() => { editor.setEditable(!props.disabled); }, [editor, props.disabled]);

  useEffect(() => editor.registerCommand(KEY_ARROW_DOWN_COMMAND, (event) => {
    if (event?.isComposing) return false;
    if (props.callbacksRef.current?.onPanelArrow?.(1)) {
      event?.preventDefault();
      event?.stopPropagation();
      return true;
    }
    if (props.callbacksRef.current?.onHistoryArrow?.("down")) {
      event?.preventDefault();
      event?.stopPropagation();
      return true;
    }
    return false;
  }, COMMAND_PRIORITY_CRITICAL), [editor, props.callbacksRef]);

  useEffect(() => editor.registerCommand(KEY_ARROW_UP_COMMAND, (event) => {
    if (event?.isComposing) return false;
    if (props.callbacksRef.current?.onPanelArrow?.(-1)) {
      event?.preventDefault();
      event?.stopPropagation();
      return true;
    }
    if (props.callbacksRef.current?.onHistoryArrow?.("up")) {
      event?.preventDefault();
      event?.stopPropagation();
      return true;
    }
    return false;
  }, COMMAND_PRIORITY_CRITICAL), [editor, props.callbacksRef]);

  useEffect(() => editor.registerCommand(KEY_ENTER_COMMAND, (event) => {
    if (!event || event.isComposing || event.keyCode === 229) return false;
    if (event.repeat && !event.shiftKey) {
      event.preventDefault();
      return true;
    }
    if (event.shiftKey) return false;
    // 面板确认与发送共用同一个 Enter：必须在第一次回调后立即返回，
    // 不能让确认插入节点后继续走 onEnter，否则 /goal 会被立刻发送；
    // 也不能在确认失败后短路到发送，避免把半截 /token 当普通消息发出。
    if (props.callbacksRef.current?.onPanelConfirm?.()) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    // 面板打开但没有可确认项时，onPanelConfirm 已消费事件；这里不会走发送。
    // 只有面板关闭时才允许 Enter 发送。
    if (props.callbacksRef.current?.onEnter(event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    return false;
  }, COMMAND_PRIORITY_CRITICAL), [editor, props.callbacksRef]);

  useEffect(() => editor.registerCommand(KEY_TAB_COMMAND, (event) => {
    if (event?.isComposing) return false;
    if (props.callbacksRef.current?.onPanelConfirm?.()) {
      event?.preventDefault();
      event?.stopPropagation();
      return true;
    }
    return false;
  }, COMMAND_PRIORITY_CRITICAL), [editor, props.callbacksRef]);

  useEffect(() => editor.registerCommand(KEY_ESCAPE_COMMAND, (event) => {
    if (props.callbacksRef.current?.onPanelEscape?.()) {
      event?.preventDefault();
      event?.stopPropagation();
      return true;
    }
    return false;
  }, COMMAND_PRIORITY_CRITICAL), [editor, props.callbacksRef]);

  // KEY_ENTER_COMMAND（CRITICAL）已覆盖 Enter 确认/发送；不再注册 KEY_DOWN 兜底，
  // 否则同一按键会二次调用 onPanelConfirm/onEnter。重复 Enter 由 KEY_ENTER 的
  // repeat 分支直接拦截。

  useEffect(() => editor.registerCommand(KEY_BACKSPACE_COMMAND, (event) => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
    const resolved = $resolveAnchor(selection);
    if (!resolved) return false;
    const text = $paragraphDisplayText(resolved.paragraphIndex);
    if (resolved.offset !== 1 || text[0] !== " ") return false;
    const paragraph = $paragraphs()[resolved.paragraphIndex];
    const first = paragraph?.getChildren()[0];
    if (!$isPromptMentionNode(first)) return false;
    event?.preventDefault();
    first.remove();
    const firstChild = paragraph!.getChildren()[0];
    if ($isTextNode(firstChild) && firstChild.getTextContent() === " ") firstChild.remove();
    if (paragraph!.getChildrenSize() === 0) paragraph!.append($createTextNode(""));
    paragraph!.selectStart();
    return true;
  }, COMMAND_PRIORITY_HIGH), [editor]);

  useEffect(() => editor.registerCommand(PASTE_COMMAND, (event) => {
    if (!(event instanceof ClipboardEvent)) return false;
    const files = [...event.clipboardData?.items ?? []]
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file);
    if (files.length && props.callbacksRef.current?.onPasteFiles(files)) {
      event.preventDefault();
      return true;
    }
    return false;
  }, COMMAND_PRIORITY_CRITICAL), [editor, props.callbacksRef]);

  useEffect(() => {
    const unregisterCopy = editor.registerCommand(COPY_COMMAND, (event) => copySelection(editor, event, false), COMMAND_PRIORITY_HIGH);
    const unregisterCut = editor.registerCommand(CUT_COMMAND, (event) => copySelection(editor, event, true), COMMAND_PRIORITY_HIGH);
    return () => {
      unregisterCopy();
      unregisterCut();
    };
  }, [editor]);

  // Lexical 是草稿的编辑期所有者；store 只保存已提交的 canonical 快照。
  // valueRef 记录「编辑器最后一次发布给 store 的 canonical」（发布监听维护），
  // 初始值就是挂载时的 prop（=编辑器初始内容）。prop 变化时分三类：
  // - canonical 已与 prop 一致：store 追平，什么都不做；
  // - prop === valueRef（编辑器刚发布、store 尚未落盘）：保留编辑器，不要整篇重建
  //   刚插入的 mention 节点；推进 valueRef 等下一次发布追平；
  // - prop 与 valueRef 不一致：这是外部命令（会话/队列切换/发送清空/历史回溯），
  //   聚焦时也必须应用，否则队列编辑和历史回溯会失效；
  // 组合输入期间文本尚未定型，延迟到 composition 结束后的下一次 prop 同步。
  useEffect(() => {
    const canonical = editor.getEditorState().read(() => $canonicalText());
    if (canonical === props.value) {
      props.valueRef.current = props.value;
      return;
    }
    if (editor.isComposing()) return;
    if (props.value === props.valueRef.current) {
      props.valueRef.current = canonical;
      return;
    }
    props.valueRef.current = props.value;
    editor.update(() => $setEditorText(props.value), { discrete: true, tag: PROGRAMMATIC_UPDATE_TAG });
  }, [editor, props.value, props.valueRef]);

  // 文本发布：照 ZCode TextContentPlugin 的 resolveTextContentPublication——
  // 只看 canonical 是否变化，变化就发布一次，并把发布值记进 valueRef（同步
  // effect 靠它区分自写与外部改动）。程序化标签不跳过发布：面板选中插入的
  // mention 节点、setText 整篇写入都带标签，它们的正文必须到达 store，
  // 否则草稿会停在插入 token 之前的旧值（新对话首发 /goal 即由此建出
  // 空会话）。setText 已在命令面先行 onChange(next)，发布值与之相同会被
  // 下面的相等判断挡掉，不会双发；外部同步写入时 prop 本就来自 store，
  // 发布值与 prop 一致只会多走一趟无变化的 onChange，由 store 侧去重。
  useEffect(() => editor.registerUpdateListener(({ editorState }) => {
    if (editor.isComposing()) return;
    const next = editorState.read(() => $canonicalText());
    if (next === props.valueRef.current) return;
    props.valueRef.current = next;
    const cursor = editorState.read(() => $displayCursor());
    props.callbacksRef.current?.onChange(next, cursor);
  }), [editor, props.callbacksRef, props.valueRef]);

  // ContentEditable 的 props 是互斥联合：aria-placeholder 出现就必须同时给
  // placeholder（照 ZCode LexicalChatInput `contentEditableProps` 同写法，
  // 三元内联合并会丢失这组联动约束并报缺少 placeholder）。
  const contentEditableProps: React.ComponentProps<typeof ContentEditable> = props.placeholder
    ? {
        "aria-placeholder": props.placeholder,
        placeholder: (
          <div className="pointer-events-none absolute inset-0 truncate px-1 py-0.5 text-ui-base leading-relaxed text-foreground-subtle">
            {props.placeholder}
          </div>
        ),
      }
    : { placeholder: null };

  const editable = (
    <ContentEditable
      aria-label="Composer 输入"
      aria-multiline="true"
      className={props.className ?? "max-h-[min(12lh,36dvh)] min-h-[1.35lh] w-full min-w-0 overflow-y-auto bg-transparent px-1 py-0.5 text-ui-base leading-relaxed outline-none [overflow-anchor:none]"}
      data-composer-editor=""
      {...contentEditableProps}
    />
  );

  return (
    <div className="relative min-w-0">
      <PlainTextPlugin
        contentEditable={editable}
        placeholder={null}
        ErrorBoundary={LexicalErrorBoundary}
      />
      <HistoryPlugin />
    </div>
  );
}

function copySelection(editor: LexicalEditor, event: ClipboardEvent | KeyboardEvent | null, cut: boolean) {
  let handled = false;
  editor.update(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection) || selection.isCollapsed()) return;
    const atomic = $getAtomicPromptSelection(selection);
    const text = $getPromptSelectionMarkdown(atomic);
    if (event instanceof ClipboardEvent) {
      event.clipboardData?.setData("text/plain", text);
      event.preventDefault();
    }
    if (cut) atomic.removeText();
    handled = true;
  });
  return handled;
}

import { defaultComponents } from "streamdown";
import {
  isValidElement,
  useMemo,
  useState,
  useEffect,
  type ComponentProps,
  type ReactNode,
} from "react";
import { shouldRenderMermaidCodeBlock } from "../lib/mermaidLanguage.js";
import { cn } from "../lib/cn.js";
import {
  getCurrentMermaidDocumentVisibility,
  resolveMermaidAutoRenderDecision,
} from "../lib/mermaidRenderBudget.js";
import { MermaidBlock } from "./MermaidBlock.js";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock.js";

/**
 * Markdown 代码元素的渲染入口（照 ZCode `message.tsx` 的自定义 code 渲染器 +
 * `code-block.tsx` 的 Mermaid 门禁移植）。
 *
 * Streamdown 的默认 `pre` 只是透传并给 `code` 注入 `data-block`，块级 UI 全在
 * `code` 组件里。流式围栏沿用代码块外壳，完成后再把正文交给高亮器。
 * mermaid 走 `renderMermaid`（流式禁渲）→ 语言识别 → 预算门禁的顺序判定。
 */

const LANGUAGE_CLASS_NAME_PATTERN = /(?:^|\s)language-([^\s]+)/;

// DefaultElementComponent 可能是类组件，必须走 JSX 而不是直接调用。
const DefaultCode = defaultComponents.code;

type MarkdownCodeProps = ComponentProps<"code"> & { node?: unknown };

function getCodeLanguage(className?: string): string {
  return className?.match(LANGUAGE_CLASS_NAME_PATTERN)?.[1] ?? "text";
}

function extractCodeText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }

  if (Array.isArray(children)) {
    return children.map(extractCodeText).join("");
  }

  if (isValidElement<{ children?: ReactNode }>(children)) {
    return extractCodeText(children.props.children);
  }

  return "";
}

function trimCodeFenceTrailingNewlines(codeText: string): string {
  return codeText.replace(/\n+$/, "");
}

// 页面隐藏期间 Mermaid render 会被跳过（预算门禁的 document-hidden 分支）；
// 可见性恢复时重算一次，让被跳过的图表在窗口重新可见后补渲染。
function useDocumentVisibilityRevision(enabled: boolean): number {
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    // 普通代码块数量和消息流同量级，不能为非 Mermaid 块批量注册页面可见性监听。
    if (!enabled) {
      return;
    }

    if (
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function"
    ) {
      return;
    }

    const handleVisibilityChange = () => {
      setRevision((current) => current + 1);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled]);

  return revision;
}

export function MarkdownCode({
  children,
  className,
  node: _node,
  streaming,
  ...codeProps
}: MarkdownCodeProps & { streaming: boolean }) {
  const isBlockCode = "data-block" in codeProps;
  const codeText = useMemo(
    () =>
      isBlockCode
        ? trimCodeFenceTrailingNewlines(extractCodeText(children))
        : "",
    [isBlockCode, children],
  );
  // 流式消息里的代码围栏会被 Streamdown 反复拆分/重挂载，Mermaid 与高亮一样
  // 等消息完成后再启动（ZCode renderMermaid={!renderStreaming} 同款）。
  const canRenderMermaidCode =
    isBlockCode &&
    !streaming &&
    shouldRenderMermaidCodeBlock(getCodeLanguage(className), codeText);
  const documentVisibilityRevision =
    useDocumentVisibilityRevision(canRenderMermaidCode);
  const mermaidAutoRenderDecision = useMemo(() => {
    if (!canRenderMermaidCode) {
      return null;
    }

    return resolveMermaidAutoRenderDecision(codeText, {
      documentVisibilityState: getCurrentMermaidDocumentVisibility(),
    });
  }, [canRenderMermaidCode, codeText, documentVisibilityRevision]);

  if (
    isBlockCode &&
    canRenderMermaidCode &&
    mermaidAutoRenderDecision?.shouldRender === true
  ) {
    return <MermaidBlock code={codeText} />;
  }

  // 行内代码照 ZCode 的自定义 code 渲染器：字号用 text-ui-sm（跟随界面字号
  // 设置），不落到 Streamdown 默认的 text-sm 固定 14px。
  if (!isBlockCode) {
    return (
      <code
        className={cn(
          "mx-0.5 rounded-md bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-ui-sm",
          className,
        )}
        {...codeProps}
      >
        {children}
      </code>
    );
  }

  const language = getCodeLanguage(className);
  return (
    <MarkdownCodeBlock code={codeText} language={language}>
      {streaming ? (
        <div data-streamdown="code-block" className="my-4 min-w-0">
          <div data-streamdown="code-block-header">{language}</div>
          <div data-streamdown="code-block-body">
            <pre><code>{codeText}</code></pre>
          </div>
        </div>
      ) : (
        <DefaultCode {...codeProps} className={className}>{children}</DefaultCode>
      )}
    </MarkdownCodeBlock>
  );
}

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "../lib/cn.js";
import { FileDisplayInline } from "../lib/fileDisplay.js";
import { buildUnifiedDiff } from "../lib/toolDiffPreview.js";
import { t } from "../i18n/messages.js";

/**
 * 权限审批卡的工具入参预览（照 ZCode `PermissionDialog` 的 blockKind 分流）。
 *
 * ZCode 把审批主体交给聊天区同一套 tool renderer（`EditToolCallBlock` /
 * `ExecuteToolCallBlock` / `WebFetchToolCallBlock` / `SearchToolCallBlock` /
 * `FallbackToolCallBlock`），按 `resolveToolCallIdentity` 的 family 选块。
 * Vela 没有那套渲染器体系，这里按 **toolName** 做等价分流，每块只用 ZCode
 * 对应渲染器的可见语言，不逐一复刻内部组件：
 *
 * | toolName            | 块         | 展示                                       |
 * | ------------------- | ---------- | ------------------------------------------ |
 * | Bash                | execute    | `$` 提示符 + 命令（默认 3lh，可展开到 10lh）|
 * | Write / Edit        | edit       | 文件行 + unified diff（max-h-60 滚动）      |
 * | Read                | read       | 文件行（图标 + 名称 + 相对路径）            |
 * | Glob / Grep         | search     | 模式（与可选的路径）                        |
 * | WebFetch            | web-fetch  | URL                                         |
 * | TodoRead / TodoWrite| fallback   | 键值行（ZCode todo 工具走通用块）           |
 * | 其它 / mcp__*       | fallback   | 格式化 JSON                                 |
 *
 * 旧实现对所有工具都摊一坨 `JSON.stringify`，用户审批时读的是调试载荷
 * ——这是本次要修的问题。块内不提供收起（ZCode
 * `getPermissionBlockInteraction` 的 `forceOpen: true`）：关键内容不能被藏起来；
 * 只有命令正文的「展开命令 / 收起」是 ZCode 自己就有的例外。
 */
export function PermissionToolPreview({
  toolName,
  input,
}: {
  toolName: string;
  input: unknown;
}) {
  const record = isPlainRecord(input) ? input : null;

  switch (toolName) {
    case "Bash":
      return <ExecutePreview input={record} />;
    case "Write":
    case "Edit":
      return <EditPreview toolName={toolName} input={record} />;
    case "Read":
      return <ReadPreview input={record} />;
    case "Glob":
    case "Grep":
      return <SearchPreview toolName={toolName} input={record} />;
    case "WebFetch":
      return <WebFetchPreview input={record} />;
    default:
      return <FallbackPreview input={input} />;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(
  record: Record<string, unknown> | null,
  key: string,
): string | null {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/** 块外壳：与审批卡其它区块同一视觉密度（12px 内距、圆角、细描边）。 */
function PreviewShell({
  children,
  scrollable = false,
}: {
  children: React.ReactNode;
  scrollable?: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2",
        scrollable && "max-h-60 overflow-auto",
      )}
    >
      {children}
    </div>
  );
}

/**
 * Bash 命令预览（ZCode `ExecuteCommand`）：`$` + 命令正文，默认 3 行、
 * 展开 10 行；正文实际溢出或已展开时显示切换按钮。
 */
function ExecutePreview({ input }: { input: Record<string, unknown> | null }) {
  const command = readString(input, "command") ?? "";
  const description = readString(input, "description");
  const contentRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element || expanded) return;
    // 按实际换行测量（ZCode 同做法），窄屏/字号变化也能正确判断是否溢出。
    const measure = () =>
      setOverflowing(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [command, expanded]);

  return (
    <PreviewShell>
      {input?.run_in_background === true && (
        <p className="mb-1.5 text-ui-sm font-medium text-foreground">{t("chat.background.approval")}</p>
      )}
      {description ? (
        <p className="mb-1.5 text-ui-sm text-[var(--color-foreground-subtle)]">
          {description}
        </p>
      ) : null}
      <div className="min-w-0 font-mono">
        <div
          ref={contentRef}
          tabIndex={expanded ? 0 : undefined}
          className={cn(
            "min-w-0 leading-5",
            expanded
              ? "max-h-[10lh] overflow-y-auto"
              : "max-h-[3lh] overflow-hidden",
          )}
        >
          <div className="flex items-start gap-2">
            <span className="shrink-0 text-[var(--color-foreground-subtle)]">
              $
            </span>
            <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words text-ui-sm">
              {command}
            </pre>
          </div>
        </div>
        {overflowing || expanded ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => {
              if (contentRef.current) contentRef.current.scrollTop = 0;
              setExpanded((value) => !value);
            }}
            className="mt-1 inline-flex items-center gap-1 text-ui-sm text-[var(--color-foreground-subtle)] transition-colors hover:text-[var(--color-foreground)]"
          >
            {expanded
              ? t("chat.toolCall.execute.collapseCommand")
              : t("chat.toolCall.execute.expandCommand")}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "size-3 transition-transform",
                expanded && "rotate-180",
              )}
            />
          </button>
        ) : null}
      </div>
    </PreviewShell>
  );
}

/**
 * 写文件预览（ZCode `EditToolCallBlock` + `EditInlineDiffContent`）：
 * Host 提供实际准备写入的内容，批量替换时每处修改都能在审批卡中查到。
 */
function EditPreview({
  toolName,
  input,
}: {
  toolName: string;
  input: Record<string, unknown> | null;
}) {
  const filePath =
    readString(input, "file_path") ?? readString(input, "path") ?? "";
  const preparedEdit = toolName === "Edit" && typeof input?.proposedContent === "string" && typeof input.previousContent === "string";
  const previous = input?.[toolName === "Write" || preparedEdit ? "previousContent" : "old_string"];
  const next = toolName === "Write" ? input?.content : preparedEdit ? input?.proposedContent : input?.new_string;
  const before = typeof previous === "string" ? previous : "";
  const after = typeof next === "string" ? next : "";
  // contextLines: 6 —— 审批卡只展示改动附近，和 ZCode `getPlainTextPatchPreviewLines`
  // 的窗口量级一致（整份文件会把卡片撑满）。
  const [page, setPage] = useState(0);
  const bodyLines = useMemo(() => buildUnifiedDiff(before, after, filePath || "file", {
    contextLines: 6,
    beforeExists: toolName === "Edit" || typeof previous === "string",
    afterExists: true,
  }).split("\n").slice(1), [before, after, filePath, toolName, previous]);
  const linesPerPage = 120;
  const pages = Math.ceil(bodyLines.length / linesPerPage);

  return (
    <div className="min-w-0 space-y-2">
      <div className="min-w-0 truncate px-1 text-ui-sm">
        {preparedEdit && typeof input.replacements === "number" && input.replacements > 1 ? (
          <span className="mr-2">{t("chat.permission.replaceMatches", { count: input.replacements })}</span>
        ) : null}
        {toolName === "Write" && previous !== undefined ? (
          <span className="mr-2">{t(previous === null ? "chat.permission.createFile" : "chat.permission.overwriteFile")}</span>
        ) : null}
        <FileDisplayInline
          path={filePath}
          options={{ showFilePath: true, iconSize: 16 }}
        />
      </div>
      <PreviewShell scrollable>
        <pre className="min-w-0 whitespace-pre-wrap break-words font-mono text-ui-sm leading-5">
          {bodyLines.slice(page * linesPerPage, (page + 1) * linesPerPage).map((line, index) => {
            const tone = line.startsWith("+")
              ? "text-[var(--color-git-added)]"
              : line.startsWith("-")
                ? "text-[var(--color-git-deleted)]"
                : "text-[var(--color-foreground-subtlest)]";
            return (
              <div key={index} className={cn("min-w-0", tone)}>
                {line.length > 0 ? line : "\u00a0"}
              </div>
            );
          })}
        </pre>
      </PreviewShell>
      {pages > 1 ? (
        <div className="flex items-center gap-3 px-1 text-ui-sm">
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>{t("chat.permission.previousDiffPage")}</button>
          <span aria-live="polite">{page + 1} / {pages}</span>
          <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>{t("chat.permission.nextDiffPage")}</button>
        </div>
      ) : null}
    </div>
  );
}

/** 读文件预览（ZCode read renderer 的摘要行）：只给文件路径。 */
function ReadPreview({ input }: { input: Record<string, unknown> | null }) {
  const filePath = readString(input, "file_path") ?? "";
  return (
    <PreviewShell>
      <div className="min-w-0 truncate text-ui-sm">
        <FileDisplayInline
          path={filePath}
          options={{ showFilePath: true, iconSize: 16 }}
        />
      </div>
    </PreviewShell>
  );
}

/** 搜索预览（ZCode `SearchToolCallBlock`）：`pattern` + 可选 `path`。 */
function SearchPreview({
  toolName,
  input,
}: {
  toolName: string;
  input: Record<string, unknown> | null;
}) {
  const pattern = readString(input, "pattern") ?? "";
  const path = readString(input, "path");
  return (
    <PreviewShell>
      <div className="flex min-w-0 items-baseline gap-2 font-mono text-ui-sm">
        <span className="shrink-0 text-[var(--color-foreground-subtlest)]">
          {toolName === "Grep" ? "re:" : "glob:"}
        </span>
        <code className="min-w-0 flex-1 break-all">{pattern}</code>
      </div>
      {path ? (
        <div className="mt-1 min-w-0 truncate text-ui-sm text-[var(--color-foreground-subtle)]">
          {path}
        </div>
      ) : null}
    </PreviewShell>
  );
}

/** 网页抓取预览（ZCode `WebFetchToolCallBlock`）：URL。 */
function WebFetchPreview({ input }: { input: Record<string, unknown> | null }) {
  const url = readString(input, "url") ?? "";
  return (
    <PreviewShell>
      <code className="min-w-0 break-all font-mono text-ui-sm">{url}</code>
    </PreviewShell>
  );
}

/**
 * 通用块（ZCode `FallbackToolCallBlock` + MCP 块）：
 * 顶层标量逐行列出，对象/数组保留 JSON 缩进——未知工具没有可靠语义，
 * 展示原样入参是唯一不误导的做法。
 */
function FallbackPreview({ input }: { input: unknown }) {
  if (input === null || input === undefined) return null;
  if (isPlainRecord(input)) {
    const entries = Object.entries(input);
    const hasNested = entries.some(
      ([, value]) => typeof value === "object" && value !== null,
    );
    if (!hasNested) {
      return (
        <PreviewShell>
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ui-sm">
            {entries.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="shrink-0 font-mono text-[var(--color-foreground-subtlest)]">
                  {key}
                </dt>
                <dd className="min-w-0 break-all">
                  {typeof value === "string" ? value : JSON.stringify(value)}
                </dd>
              </div>
            ))}
          </dl>
        </PreviewShell>
      );
    }
  }
  return (
    <PreviewShell scrollable>
      <pre className="min-w-0 whitespace-pre-wrap break-all font-mono text-ui-xs leading-relaxed text-[var(--color-foreground-subtle)]">
        {JSON.stringify(input, null, 2)}
      </pre>
    </PreviewShell>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronRight, FileText, RefreshCw } from "lucide-react";
import { CodeBlock } from "streamdown";
import type { GitFileChange, GitSourceId } from "@vela/shared";
import { CODE_HIGHLIGHT_MAX_CHARS } from "../../lib/codeViewerLanguage.js";
import { cn } from "../../lib/cn.js";
import type { GitReviewTarget } from "../../lib/sidePaneTabs.js";
import { t } from "../../i18n/messages.js";
import { useVelaServices } from "../../store/StoreProvider.js";
import { GitChangeLabel } from "../ConversationGitCapsule.js";
import { useGitChanges } from "../GitStatusRepositoryContext.js";

export function GitPane({ rootPath, target, onOpenFile, onSelect }: {
  rootPath: string;
  target: GitReviewTarget;
  onOpenFile(path: string): void;
  onSelect(target: GitReviewTarget): void;
}) {
  const { result, error, refresh } = useGitChanges();
  const list = useRef<HTMLDivElement>(null);
  const selection = useRef<HTMLDivElement>(null);
  const files = result?.changes.filter((file) => file.sourceId === target.sourceId);
  const selected = files?.find((file) => file.path === target.path);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = selection.current?.offsetTop ?? 0;
  }, [target, selected?.path]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
        {(["unstaged", "staged"] as GitSourceId[]).map((sourceId) => (
          <button key={sourceId} type="button" aria-pressed={target.sourceId === sourceId}
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-ui-caption text-foreground-subtle hover:bg-hover aria-pressed:bg-selected aria-pressed:text-foreground"
            onClick={() => onSelect({ sourceId })}>
            {t(`git.source.${sourceId}`)}
            <span className="tabular-nums">{result?.changes.filter((file) => file.sourceId === sourceId).length}</span>
          </button>
        ))}
        <button type="button" className="ml-auto rounded-md p-1.5 hover:bg-hover" aria-label={t("common.refresh")} onClick={refresh}>
          <RefreshCw className="size-3.5" />
        </button>
      </div>
      {error && result && <p role="alert" className="px-3 pt-2 text-ui-sm wrap-anywhere text-destructive">{error}</p>}
      <div ref={list} className="relative min-h-0 flex-1 overflow-auto overscroll-contain p-2">
        {files?.length ? files.map((file) => {
          const open = file === selected;
          return (
            <div key={`${file.sourceId}:${file.path}`} ref={open ? selection : undefined}>
              <div className={cn("sticky top-0 z-10 flex min-w-0 items-center rounded-md bg-background", open && "bg-menu")}>
                <button type="button" aria-expanded={open} title={file.path}
                  className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-ui-caption hover:bg-hover aria-expanded:bg-selected"
                  onClick={() => onSelect({ sourceId: file.sourceId, path: open ? undefined : file.path })}>
                  <ChevronRight className={cn("size-3.5 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
                  <GitChangeLabel file={file} />
                </button>
                {file.status !== "D" && <button type="button" title={t("git.openFile")} aria-label={t("git.openFile")} className="ml-1 rounded-md p-1.5 hover:bg-hover" onClick={() => onOpenFile(file.path)}><FileText className="size-4" /></button>}
              </div>
              {open && <GitPatch rootPath={rootPath} file={file} />}
            </div>
          );
        }) : <p role="status" className="p-4 text-center text-ui-caption text-foreground-subtle wrap-anywhere">{error ?? t(result ? "vela.fileTree.noChangedFiles" : "common.loading")}</p>}
      </div>
    </div>
  );
}

function GitPatch({ rootPath, file }: { rootPath: string; file: GitFileChange }) {
  const { gitService } = useVelaServices();
  const [state, setState] = useState<{ patch?: string; error?: string }>({});
  useEffect(() => {
    let stale = false;
    void gitService.diff({ rootPath, path: file.path, sourceId: file.sourceId }).then(({ patch }) => {
      if (!stale) setState({ patch });
    }).catch((error: unknown) => {
      if (!stale) setState({ error: error instanceof Error ? error.message : String(error) });
    });
    return () => { stale = true; };
  }, [gitService, rootPath, file]);
  if (!state.patch) return <div role="status" className="p-3 text-ui-caption text-foreground-subtle wrap-anywhere">{state.error ?? t(state.patch === undefined ? "common.loading" : "git.noPatch")}</div>;
  return (
    <div className="vela-code-preview my-1 overflow-x-auto rounded-md border border-border select-text">
      {state.patch.length > CODE_HIGHLIGHT_MAX_CHARS
        ? <pre className="p-2 font-mono text-ui-caption">{state.patch}</pre>
        : <CodeBlock code={state.patch} language="diff" lineNumbers={false} />}
    </div>
  );
}

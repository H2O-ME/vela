import { FileDiff, GitBranch } from "lucide-react";
import type { GitFileChange } from "@vela/shared";
import { t } from "../i18n/messages.js";
import { FileDisplayIcon, FileDisplayInline, resolveFileDisplayDescriptor } from "../lib/fileDisplay.js";
import { getGitStatusIndicator, getGitStatusTextClassName, resolveWorkspaceFileGitStatus } from "../lib/gitStatus.js";
import type { GitReviewTarget } from "../lib/sidePaneTabs.js";
import { StatusCapsule, StatusCapsuleTitle } from "./ComposerStatusRow.js";
import { useGitChanges } from "./GitStatusRepositoryContext.js";
import { ScrollFadeViewport } from "./ui/scroll-fade-viewport.js";
import { Button } from "./ui/button.js";

function ChangeStats({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="flex shrink-0 items-center gap-1 tabular-nums">
      <span className="text-diff-added">+{added}</span>
      <span className="text-diff-removed">−{removed}</span>
    </span>
  );
}

export function GitChangeLabel({ file }: { file: GitFileChange }) {
  const kind = resolveWorkspaceFileGitStatus(file.status);
  return (
    <>
      <FileDisplayInline path={file.path} options={{
        showFilePath: true, className: "flex min-w-0 flex-1 items-center gap-2",
        fileNameClassName: "max-w-[70%] shrink-0 truncate text-ui-base last:max-w-full last:shrink",
        filePathClassName: "min-w-0 truncate text-ui-caption text-foreground-subtlest",
      }} />
      {file.added + file.removed > 0 ? <ChangeStats {...file} /> : kind && (
        <span className={getGitStatusTextClassName(kind)}>{getGitStatusIndicator(kind)}</span>
      )}
    </>
  );
}

export function ConversationGitCapsule({ onOpenGitReview }: { onOpenGitReview(target: GitReviewTarget): void }) {
  const { result } = useGitChanges();
  if (!result?.changes.length) return null;
  const { changes, branch } = result;
  const counts = changes.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
  const count = new Set(changes.map((file) => file.path)).size;
  const sources = ["unstaged", "staged"] as const;
  return (
    <StatusCapsule id="git" label={t("chat.capsule.files", { count })} title={t("chat.capsule.gitTooltip")}
      icon={<FileDiff className="size-4" />} secondary={<ChangeStats {...counts} />}>
      {(close) => (
        <>
          <ScrollFadeViewport className="-mx-2 max-h-64 flex-none overscroll-y-contain px-2">
            {sources.flatMap((sourceId) => changes.filter((file) => file.sourceId === sourceId).map((file) => {
              const { fileIconSrc, fileName } = resolveFileDisplayDescriptor(file.path);
              const title = `${file.path} · ${t(`git.source.${sourceId}`)}`;
              return (
                <button key={`${sourceId}:${file.path}`} type="button" title={title} aria-label={title}
                  className="flex w-full items-center gap-2 rounded-lg p-2 text-left text-ui-base hover:bg-hover focus-visible:bg-hover"
                  onClick={() => { close(); onOpenGitReview({ sourceId, path: file.path }); }}>
                  <FileDisplayIcon src={fileIconSrc} size={16} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{fileName}</span>
                  {file.added + file.removed > 0 && <ChangeStats {...file} />}
                </button>
              );
            }))}
          </ScrollFadeViewport>
          <div className="shrink-0">
            <div aria-hidden className="my-1 border-t-[0.5px] border-border/50" />
            <Button variant="ghost" data-status-git-view-all=""
              className="h-8 w-full justify-start gap-2 rounded-lg border-0 px-2 text-left text-ui-base font-normal text-foreground"
              onClick={() => { close(); onOpenGitReview({ sourceId: changes.some((file) => file.sourceId === "unstaged") ? "unstaged" : "staged" }); }}>
              <FileDiff className="size-4" />
              <span className="min-w-0 flex-1 text-left">{t("chat.statusPanel.viewAllChanges")}</span>
              <span className="shrink-0 text-ui-sm text-foreground-subtle">{count}</span>
            </Button>
            {branch && <div title={branch} className="flex h-8 w-full min-w-0 items-center gap-2 px-2 text-ui-base">
              <GitBranch className="size-4 shrink-0" />
              <StatusCapsuleTitle title={branch} />
            </div>}
          </div>
        </>
      )}
    </StatusCapsule>
  );
}

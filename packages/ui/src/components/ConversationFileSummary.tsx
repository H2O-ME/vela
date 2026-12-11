import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, LoaderCircle, Undo2 } from "lucide-react";
import type {
  TurnFileChangeItem,
  TurnFileRewindPreview,
  TurnHeaderRow,
} from "@vela/shared";
import { buildUnifiedDiff } from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { FileDisplayInline } from "../lib/fileDisplay.js";
import { useDismissOnApprovalNavigation, useVelaServices, useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";

/**
 * 轮尾文件变更卡（照 ZCode `MessageChangeSummaryPanel`）。
 *
 * 数据分两层：
 * - 聚合值（文件数 / +A / -D / 撤销状态）随 turnHeader 进入快照；
 * - 逐文件明细（含 before/after 全文）与撤销预检按需查询，展开或点撤销
 *   时才走服务，避免长会话的历史全文塞进每一帧。
 *
 * 文件行结构照 ZCode：左 FileDisplayInline（文件名 + 目录）→ 中增减统计 →
 * 右「审查」钮（开 diff）+ 打开钮（开源文件）。diff 由 before/after 现场
 * 生成 unified patch 交给右侧预览（ZCode `buildChangeSummaryDiffViewerSource`
 * 的 multi-file-diff 分支；Vela 预览以语言 diff 渲染同一份 patch）。
 */
export function ConversationFileSummary({
  sessionId,
  header,
  onOpenFilePreview,
}: {
  sessionId: string;
  header: TurnHeaderRow;
  /**
   * 文件行打开（ZCode onOpenCodeViewer 同职责）：
   * - 点行 / 点「审查」→ 带 before/after 开 diff；
   * - 点「打开」钮 → 不带快照开全文源文件。
   */
  onOpenFilePreview?: (
    relativePath: string,
    previewPatch?: { beforeContent: string | null; afterContent: string | null } | null,
  ) => void;
}) {
  const services = useVelaServices();
  const summary = header.fileChanges;
  const rewindLocked = useVelaStore(
    (state) =>
      state.control.phase === "running" || state.subagents.running.length > 0 || state.pendingInteractions.length > 0,
  );
  const interrupted = summary?.state === "interrupted";
  const reverted = summary?.state === "reverted";
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? interrupted;
  const [items, setItems] = useState<TurnFileChangeItem[] | null>(null);
  const [detailsError, setDetailsError] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  useDismissOnApprovalNavigation(dialogOpen, () => setDialogOpen(false));
  const [preview, setPreview] = useState<TurnFileRewindPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 文件进度随后台修订号变化。已展开的卡片也要重新查询，忽略先前查询的迟到结果。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setItems(null);
    setDetailsError(false);
    services.sessionService
      .fileChanges({ sessionId, turnId: header.turnId })
      .then((next) => {
        if (!cancelled) setItems(next);
      })
      .catch(() => {
        if (!cancelled) setDetailsError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [header.turnId, open, services.sessionService, sessionId, summary?.state, summary?.rewindRevision]);

  useEffect(() => {
    if (!dialogOpen || applying || reverted) return;
    let cancelled = false;
    setPreview(null);
    setPreviewLoading(true);
    services.sessionService.previewFileRewind({ sessionId, turnId: header.turnId })
      .then((next) => {
        if (!cancelled) setPreview(next);
      })
      .catch(() => {
        if (!cancelled) setErrorMessage(t("chat.changeSummary.rewindDialog.error"));
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => { cancelled = true; };
  }, [dialogOpen, applying, reverted, header.turnId, services.sessionService, sessionId, summary?.rewindRevision]);

  useEffect(() => {
    if (!dialogOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!applying) setDialogOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [applying, dialogOpen]);

  if (!summary) return null;

  function openRewindDialog(): void {
    setDialogOpen(true);
    setPreview(null);
    setErrorMessage(null);
  }

  async function applyRewind(): Promise<void> {
    if (applying || rewindLocked || !preview?.canApply) return;
    setApplying(true);
    setErrorMessage(null);
    try {
      const result = await services.sessionService.rewindFiles({
        sessionId,
        turnId: header.turnId,
        ...(interrupted ? { resume: true } : {}),
      });
      if (result.applied) {
        setDialogOpen(false);
        return;
      }
      // 继续操作可能只还原部分文件；保留对话框供用户查看剩余项。
      setPreview(result);
      if (!interrupted) {
        setErrorMessage(t(result.unsafe.some((item) => item.reason === "uncertainWrite")
          ? "chat.changeSummary.rewindDialog.uncertain" : "chat.changeSummary.rewindDialog.cannotApply"));
      }
    } catch {
      setErrorMessage(t("chat.changeSummary.rewindDialog.error"));
    } finally {
      setApplying(false);
    }
  }

  const changedLabel = t("chat.changeSummary.filesChanged.other", {
    count: summary.files,
  });

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-card)]">
        <div className="flex h-10 items-center justify-between gap-3 px-2 transition-colors hover:bg-[var(--color-hover)]">
          <button
            type="button"
            aria-expanded={open}
            aria-label={t(
              open
                ? "chat.changeSummary.collapse"
                : "chat.changeSummary.expand",
            )}
            onClick={() => setExpanded(!open)}
            className="flex h-full min-w-0 flex-1 items-center gap-2 px-1 text-left text-ui-base text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-input-border-focused)]"
          >
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-[var(--color-foreground-subtlest)] transition-transform",
                open ? "rotate-90" : "rotate-0",
              )}
              strokeWidth={2}
            />
            <span className="min-w-0 truncate font-medium">{changedLabel}</span>
            <span className="shrink-0 tabular-nums">
              <span className="text-[var(--color-success)]">
                +{summary.additions}
              </span>{" "}
              <span className="text-[var(--color-danger)]">
                -{summary.deletions}
              </span>
            </span>
            {reverted || interrupted ? (
              <span className="shrink-0 rounded-sm bg-[var(--color-input)] px-1.5 py-0.5 text-ui-xs text-[var(--color-foreground-subtle)]">
                {t(reverted ? "chat.changeSummary.reverted" : "chat.changeSummary.interrupted")}
              </span>
            ) : null}
          </button>
          {!reverted ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={rewindLocked || applying}
              title={
                rewindLocked
                  ? t("chat.changeSummary.rewindLocked")
                  : t(interrupted ? "chat.changeSummary.resume" : "chat.changeSummary.rewind")
              }
              onClick={openRewindDialog}
            >
              {(dialogOpen && previewLoading) || applying ? (
                <LoaderCircle
                  className="size-3.5 animate-spin"
                  strokeWidth={2}
                />
              ) : (
                <Undo2 className="size-3.5" strokeWidth={1.8} />
              )}
              <span>{t(interrupted ? "chat.changeSummary.resume" : "chat.changeSummary.rewind")}</span>
            </Button>
          ) : null}
        </div>

        {open ? (
          <div className="grid w-full border-t border-[var(--color-border)]">
            {detailsError ? (
              <div className="px-2 py-1.5 text-ui-base text-[var(--color-foreground-subtle)]">
                {t("chat.changeSummary.diffUnavailable")}
              </div>
            ) : items === null ? (
              <div className="flex h-8 items-center gap-2 px-2 text-ui-base text-[var(--color-foreground-subtle)]">
                <LoaderCircle
                  className="size-3.5 animate-spin"
                  strokeWidth={2}
                />
                {t("chat.changeSummary.rewindDialog.loading")}
              </div>
            ) : items.length === 0 ? (
              <div className="px-2 py-1.5 text-ui-base text-[var(--color-foreground-subtle)]">
                {t("chat.changeSummary.diffUnavailable")}
              </div>
            ) : (
              items.map((item) => {
                // 照 ZCode `MessageChangeSummaryPanel` 文件行三段结构：
                // 文件名+目录（FileDisplayInline）→ 增减统计 → 「审查」开 diff
                // +「打开」开源文件。点行本身等价于点「审查」。
                const patch = {
                  beforeContent: item.beforeContent,
                  afterContent: item.afterContent,
                };
                const canOpen = Boolean(onOpenFilePreview);
                return (
                  <div
                    key={item.relativePath}
                    role={canOpen ? "button" : undefined}
                    tabIndex={canOpen ? 0 : undefined}
                    aria-disabled={!canOpen}
                    className={cn(
                      "flex w-full items-center gap-1 bg-[var(--color-background)]/50 px-2 py-2 transition-colors",
                      canOpen && "cursor-pointer hover:bg-[var(--color-hover)]/30",
                    )}
                    title={item.relativePath}
                    onClick={() => onOpenFilePreview?.(item.relativePath, patch)}
                    onKeyDown={(event) => {
                      if (!onOpenFilePreview) return;
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      onOpenFilePreview(item.relativePath, patch);
                    }}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <FileDisplayInline
                        path={item.relativePath}
                        options={{
                          showFilePath: true,
                          iconSize: 16,
                          className:
                            "inline-flex min-w-0 max-w-full items-center gap-1.5",
                          fileNameClassName:
                            "truncate text-ui-base font-medium text-[var(--color-foreground)]",
                          filePathClassName:
                            "truncate text-ui-base text-[var(--color-foreground-subtlest)]",
                        }}
                      />
                      {item.rewindState ? (
                        <span className="shrink-0 text-ui-sm text-[var(--color-foreground-subtle)]">
                          {t(`chat.changeSummary.fileState.${item.rewindState}`)}
                        </span>
                      ) : item.uncertain ? (
                        <span className="shrink-0 text-ui-sm text-[var(--color-foreground-subtle)]">
                          {t("chat.changeSummary.uncertain")}
                        </span>
                      ) : null}
                    </div>
                    <span className="flex shrink-0 items-center gap-2 tabular-nums text-ui-base">
                      {item.additions > 0 ? (
                        <span className="text-[var(--color-success)]">
                          +{item.additions}
                        </span>
                      ) : null}
                      {item.deletions > 0 ? (
                        <span className="text-[var(--color-danger)]">
                          -{item.deletions}
                        </span>
                      ) : null}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={!canOpen}
                        aria-label={t("chat.changeSummary.review")}
                        title={t("chat.changeSummary.review")}
                        className="h-7 gap-1.5 rounded-lg bg-[var(--color-input)] px-2 text-ui-base"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenFilePreview?.(item.relativePath, patch);
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                      >
                        <span>{t("chat.changeSummary.review")}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={!canOpen}
                        aria-label={t("chat.changeSummary.openInEditor")}
                        title={t("chat.changeSummary.openInEditor")}
                        className="h-7 gap-1.5 rounded-lg bg-[var(--color-input)] px-2 text-ui-base"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenFilePreview?.(item.relativePath, null);
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                      >
                        <span>{t("chat.changeSummary.openInEditor")}</span>
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : null}
      </div>

      {dialogOpen && !reverted ? (
        <RewindDialog
          interrupted={interrupted}
          locked={rewindLocked}
          preview={preview}
          loading={previewLoading}
          applying={applying}
          errorMessage={errorMessage}
          onCancel={() => {
            if (!applying) setDialogOpen(false);
          }}
          onConfirm={() => void applyRewind()}
        />
      ) : null}
    </>
  );
}

function RewindDialog({
  interrupted,
  locked,
  preview,
  loading,
  applying,
  errorMessage,
  onCancel,
  onConfirm,
}: {
  interrupted: boolean;
  locked: boolean;
  preview: TurnFileRewindPreview | null;
  loading: boolean;
  applying: boolean;
  errorMessage: string | null;
  onCancel(): void;
  onConfirm(): void;
}) {
  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--color-overlay)] p-4 animate-in fade-in-0 duration-100"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="file-rewind-dialog-title"
        className="w-full max-w-lg rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] p-4 shadow-[var(--shadow-menu)] animate-in fade-in-0 zoom-in-95 duration-100"
      >
        <h2
          id="file-rewind-dialog-title"
          className="text-ui-base font-semibold text-[var(--color-foreground)]"
        >
          {t(interrupted ? "chat.changeSummary.resume" : "chat.changeSummary.rewindDialog.title")}
        </h2>
        <p className="mt-2 text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)]">
          {t(interrupted ? "chat.changeSummary.rewindDialog.resumeDescription" : "chat.changeSummary.rewindDialog.description")}
        </p>

        <div className="mt-3 max-h-64 overflow-y-auto rounded-lg border border-[var(--color-border)]">
          {loading ? (
            <div className="flex items-center gap-2 px-3 py-3 text-ui-base text-[var(--color-foreground-subtle)]">
              <LoaderCircle className="size-3.5 animate-spin" strokeWidth={2} />
              {t("chat.changeSummary.rewindDialog.loading")}
            </div>
          ) : preview === null ? (
            <div className="px-3 py-3 text-ui-base text-[var(--color-foreground-subtle)]">
              {t("chat.changeSummary.rewindDialog.noPreview")}
            </div>
          ) : (
            <>
              {preview.restored && preview.restored.length > 0 && (
                <>
                  <div className="border-b border-[var(--color-border)] px-3 py-2 text-ui-sm text-[var(--color-foreground-subtle)]">
                    {t("chat.changeSummary.rewindDialog.restoredTitle", { count: preview.restored.length })}
                  </div>
                  {preview.restored.map((item) => (
                    <div key={item.relativePath} className="break-all px-3 py-1.5 text-ui-base">{item.relativePath}</div>
                  ))}
                </>
              )}
              <div className="border-b border-[var(--color-border)] px-3 py-2 text-ui-sm text-[var(--color-foreground-subtle)]">
                {t("chat.changeSummary.rewindDialog.safeTitle", {
                  count: preview.items.length,
                })}
              </div>
              {preview.items.length === 0 ? (
                <div className="px-3 py-2 text-ui-base text-[var(--color-foreground-subtle)]">
                  {t("chat.changeSummary.rewindDialog.noSafeFiles")}
                </div>
              ) : (
                preview.items.map((item) => (
                  <div
                    key={item.relativePath}
                    className="flex items-center gap-2 border-b border-[var(--color-border)]/50 px-3 py-1.5 last:border-b-0"
                  >
                    <span className="min-w-0 flex-1 truncate text-ui-base">
                      {item.relativePath}
                    </span>
                    <span className="shrink-0 tabular-nums text-ui-sm">
                      <span className="text-[var(--color-success)]">
                        +{item.additions}
                      </span>{" "}
                      <span className="text-[var(--color-danger)]">
                        -{item.deletions}
                      </span>
                    </span>
                  </div>
                ))
              )}
              <div className="border-t border-[var(--color-border)] px-3 py-2 text-ui-sm text-[var(--color-foreground-subtle)]">
                {t("chat.changeSummary.rewindDialog.unsafeTitle", {
                  count: preview.unsafe.length,
                })}
              </div>
              {preview.unsafe.length === 0 ? (
                <div className="px-3 py-2 text-ui-base text-[var(--color-foreground-subtle)]">
                  {t("chat.changeSummary.rewindDialog.noUnsafeFiles")}
                </div>
              ) : (
                preview.unsafe.map((item) => (
                  <div
                    key={item.relativePath}
                    className="flex flex-col gap-0.5 border-b border-[var(--color-border)]/50 px-3 py-1.5 last:border-b-0"
                  >
                    <span className="truncate text-ui-base">
                      {item.relativePath}
                    </span>
                    <span className="text-ui-sm text-[var(--color-danger)]">
                      {t(
                        `chat.changeSummary.rewindDialog.reason.${item.reason}`,
                      )}
                    </span>
                  </div>
                ))
              )}
            </>
          )}
        </div>

        {errorMessage ? (
          <p role="alert" className="mt-2 text-ui-sm text-[var(--color-danger)]">
            {errorMessage}
          </p>
        ) : null}

        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={applying}
            onClick={onCancel}
          >
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={
              locked || applying || loading || preview === null || !preview.canApply
            }
            onClick={onConfirm}
          >
            {applying ? (
              <LoaderCircle className="size-3.5 animate-spin" strokeWidth={2} />
            ) : null}
            {t(interrupted ? "chat.changeSummary.resume" : "chat.changeSummary.rewindDialog.confirm")}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

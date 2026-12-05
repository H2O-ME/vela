import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, FileCode2, LoaderCircle, Undo2 } from "lucide-react";
import type {
  TurnFileChangeItem,
  TurnFileRewindPreview,
  TurnHeaderRow,
} from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { useDismissOnApprovalNavigation, useVelaServices, useVelaStore } from "../store/StoreProvider.js";
import { Button } from "./ui/button.js";

/**
 * 轮尾文件变更卡（照 ZCode `v4/ConversationFileSummaryPanel.tsx`）。
 *
 * 数据分两层：
 * - 聚合值（文件数 / +A / -D / 撤销状态）随 turnHeader 进入快照；
 * - 逐文件明细与撤销预检按需查询，展开或点撤销时才走服务，避免长会话的
 *   历史明细全部塞进帧。
 *
 * 差异：ZCode 的文件行打开 CodeViewer 看 patch diff；Vela 没有逐行 diff 视图，
 * 点击文件行走右侧面板的只读预览（onOpenFilePreview，ZCode
 * openCodeViewerSidePane 的宿主化等价物）。
 */
export function ConversationFileSummary({
  sessionId,
  header,
  onOpenFilePreview,
}: {
  sessionId: string;
  header: TurnHeaderRow;
  /** 文件行点击 → 打开右侧预览面板（ZCode openDiff 的宿主化等价物）。 */
  onOpenFilePreview?: (relativePath: string) => void;
}) {
  const services = useVelaServices();
  const summary = header.fileChanges;
  const rewindLocked = useVelaStore(
    (state) =>
      state.control.phase === "running" || state.pendingInteractions.length > 0,
  );
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<TurnFileChangeItem[] | null>(null);
  const [detailsError, setDetailsError] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  useDismissOnApprovalNavigation(dialogOpen, () => setDialogOpen(false));
  const [preview, setPreview] = useState<TurnFileRewindPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const reverted = summary?.state === "reverted";

  // 展开时才拉明细；撤销会改变明细集合，关掉再开时重新拉一次。
  useEffect(() => {
    if (!open || items !== null) return;
    let cancelled = false;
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
  }, [header.turnId, items, open, services.sessionService, sessionId]);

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

  async function openRewindDialog(): Promise<void> {
    setDialogOpen(true);
    setPreview(null);
    setErrorMessage(null);
    setPreviewLoading(true);
    try {
      setPreview(
        await services.sessionService.previewFileRewind({
          sessionId,
          turnId: header.turnId,
        }),
      );
    } catch {
      setErrorMessage(t("chat.changeSummary.rewindDialog.error"));
    } finally {
      setPreviewLoading(false);
    }
  }

  async function applyRewind(): Promise<void> {
    setApplying(true);
    setErrorMessage(null);
    try {
      const result = await services.sessionService.rewindFiles({
        sessionId,
        turnId: header.turnId,
      });
      if (result.applied) {
        setDialogOpen(false);
        setItems(null);
        return;
      }
      // 预检与落地之间文件被改过：展示新的预检结果，让用户看到哪些文件不安全。
      setPreview(result);
      setItems(null);
      setErrorMessage(t(result.unsafe.some((item) => item.reason === "uncertainWrite")
        ? "chat.changeSummary.rewindDialog.uncertain" : "chat.changeSummary.rewindDialog.cannotApply"));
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
            onClick={() => setOpen((value) => !value)}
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
            {reverted ? (
              <span className="shrink-0 rounded-sm bg-[var(--color-input)] px-1.5 py-0.5 text-ui-xs text-[var(--color-foreground-subtle)]">
                {t("chat.changeSummary.reverted")}
              </span>
            ) : null}
          </button>
          {!reverted ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={rewindLocked || previewLoading || applying}
              title={
                rewindLocked
                  ? t("chat.changeSummary.rewindLocked")
                  : t("chat.changeSummary.rewind")
              }
              onClick={() => void openRewindDialog()}
            >
              {previewLoading || applying ? (
                <LoaderCircle
                  className="size-3.5 animate-spin"
                  strokeWidth={2}
                />
              ) : (
                <Undo2 className="size-3.5" strokeWidth={1.8} />
              )}
              <span>{t("chat.changeSummary.rewind")}</span>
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
              items.map((item) => (
                // 照 ZCode ConversationFileSummaryPanel 的文件行：可点击打开预览
                // （ZCode 打开 CodeViewer diff，Vela 打开右侧只读预览面板），
                // hover 反馈与角色语义同款。
                <div
                  key={item.relativePath}
                  role={onOpenFilePreview ? "button" : undefined}
                  tabIndex={onOpenFilePreview ? 0 : undefined}
                  aria-disabled={!onOpenFilePreview}
                  className={cn(
                    "flex w-full items-center gap-2 bg-[var(--color-background)]/50 px-2 py-2 transition-colors",
                    onOpenFilePreview &&
                      "cursor-pointer hover:bg-[var(--color-hover)]/30",
                  )}
                  title={item.relativePath}
                  onClick={() => onOpenFilePreview?.(item.relativePath)}
                  onKeyDown={(event) => {
                    if (!onOpenFilePreview) return;
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onOpenFilePreview(item.relativePath);
                  }}
                >
                  <FileCode2
                    className="size-3.5 shrink-0 text-[var(--color-foreground-subtlest)]"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate text-ui-base text-[var(--color-foreground)]">
                    {item.relativePath}
                  </span>
                  {item.uncertain ? <span>{t("chat.changeSummary.uncertain")}</span> : null}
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
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>

      {dialogOpen ? (
        <RewindDialog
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
  preview,
  loading,
  applying,
  errorMessage,
  onCancel,
  onConfirm,
}: {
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
          {t("chat.changeSummary.rewindDialog.title")}
        </h2>
        <p className="mt-2 text-ui-sm leading-relaxed text-[var(--color-foreground-subtle)]">
          {t("chat.changeSummary.rewindDialog.description")}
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
          <p className="mt-2 text-ui-sm text-[var(--color-danger)]">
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
              applying || loading || preview === null || !preview.canApply
            }
            onClick={onConfirm}
          >
            {applying ? (
              <LoaderCircle className="size-3.5 animate-spin" strokeWidth={2} />
            ) : null}
            {t("chat.changeSummary.rewindDialog.confirm")}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

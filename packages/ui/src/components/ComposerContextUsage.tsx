import { useMemo, useRef, useState } from "react";
import type {
  ContextUsageBreakdownItem,
  SessionUsageState,
} from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import { cn } from "../lib/cn.js";
import { MenuPopover } from "./ui/menu-popover.js";

/**
 * 上下文容量圆环与明细（移植 ZCode `chat-input-toolbar/contextUsage.tsx`
 * 的纯上下文部分 + `components/ai-elements/context.tsx` 的圆环几何）。
 *
 * 与 ZCode 的裁剪（照 Vela 数据面，如实说明）：
 * - ZCode 面板还含 Coding Plan / Start Plan 额度段——Vela 没有对应账单
 *   能力，不做；
 * - ZCode 是 HoverCard（hover 打开）；Vela 用既有 `MenuPopover`
 *   （点击切换，与胶囊浮层同一套行为）；
 * - 分段色用 ZCode 的 `--color-usage-chart-1` color-mix 递减
 *   （主题 token 名已同名，色值在 styles.css 落地前用 currentColor 兜底）。
 *
 * 数据：store `usage.contextWindow`（used/max/breakdown/cacheHitRate），
 * 由 Host 在每轮组装后分类写入（agent-core classifier）。无窗口配置或
 * used<=0 时不渲染（照 ZCode `getRenderableTaskUsage`，不显示误导性 0%）。
 */

const ICON_RADIUS = 10;
const ICON_VIEWBOX = 24;
const ICON_CENTER = 12;
const ICON_STROKE_WIDTH = 4;
const CACHE_HIT_RATE_DISPLAY_THRESHOLD = 0.78;

const BREAKDOWN_COLORS = [
  "var(--color-brand)",
  "color-mix(in oklab, var(--color-brand) 78%, var(--color-surface))",
  "color-mix(in oklab, var(--color-brand) 58%, var(--color-surface))",
  "color-mix(in oklab, var(--color-brand) 42%, var(--color-surface))",
  "color-mix(in oklab, var(--color-brand) 28%, var(--color-surface))",
] as const;

const BREAKDOWN_LABEL_ID = {
  messages: "chat.contextUsage.breakdown.messages",
  system_prompt: "chat.contextUsage.breakdown.systemPrompt",
  meta_user_context: "chat.contextUsage.breakdown.metaUserContext",
  skills: "chat.contextUsage.breakdown.skills",
  tool_prompt: "chat.contextUsage.breakdown.toolPrompt",
  system_tool_schemas: "chat.contextUsage.breakdown.systemTools",
  mcp_tool_schemas: "chat.contextUsage.breakdown.mcpTools",
} as const satisfies Record<ContextUsageBreakdownItem["source"], string>;

/** 渲染门槛（照 ZCode `getRenderableTaskUsage`）。 */
function renderableWindow(usage: SessionUsageState) {
  const ctx = usage.contextWindow;
  if (!ctx) return null;
  if (
    !Number.isFinite(ctx.usedTokens) ||
    !Number.isFinite(ctx.maxTokens) ||
    ctx.usedTokens <= 0 ||
    ctx.maxTokens <= 0
  ) {
    return null;
  }
  return ctx;
}

function formatCompactToken(value: number, maximumFractionDigits = 1): string {
  if (!Number.isFinite(value)) return "";
  return new Intl.NumberFormat(undefined, {
    notation: Math.abs(value) >= 1000 ? "compact" : "standard",
    maximumFractionDigits,
    minimumFractionDigits: 0,
  }).format(value);
}

function formatPercent(value: number): string {
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 1,
    style: "percent",
  }).format(Math.max(0, Math.min(1, value)));
}

interface Segment {
  source: ContextUsageBreakdownItem["source"];
  chars: number;
  percent: number;
}

function buildSegments(
  breakdown: readonly ContextUsageBreakdownItem[] | undefined,
): Segment[] {
  const bySource = new Map<ContextUsageBreakdownItem["source"], number>();
  for (const item of breakdown ?? []) {
    if (!Number.isFinite(item.chars) || item.chars <= 0) continue;
    bySource.set(item.source, (bySource.get(item.source) ?? 0) + item.chars);
  }
  const total = [...bySource.values()].reduce((sum, v) => sum + v, 0);
  if (total <= 0) return [];
  return [...bySource.entries()]
    .map(([source, chars]) => ({ source, chars, percent: chars / total }))
    .sort((a, b) => b.chars - a.chars);
}

function ContextIcon({ percent }: { percent: number }) {
  const circumference = 2 * Math.PI * ICON_RADIUS;
  const dashOffset = circumference * (1 - percent);
  return (
    <svg
      aria-hidden="true"
      className="size-3.5"
      focusable="false"
      style={{ color: "currentcolor" }}
      viewBox={`0 0 ${ICON_VIEWBOX} ${ICON_VIEWBOX}`}
    >
      <circle
        cx={ICON_CENTER}
        cy={ICON_CENTER}
        fill="none"
        opacity="0.25"
        r={ICON_RADIUS}
        stroke="currentColor"
        strokeWidth={ICON_STROKE_WIDTH}
      />
      <circle
        cx={ICON_CENTER}
        cy={ICON_CENTER}
        fill="none"
        opacity="0.7"
        r={ICON_RADIUS}
        stroke="currentColor"
        strokeDasharray={`${circumference} ${circumference}`}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
        strokeWidth={ICON_STROKE_WIDTH}
        style={{ transform: "rotate(-90deg)", transformOrigin: "center" }}
      />
    </svg>
  );
}

export function ComposerContextUsage() {
  const usage = useVelaStore((state) => state.usage);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const ctx = renderableWindow(usage);

  const segments = useMemo(
    () => buildSegments(ctx?.breakdown),
    [ctx?.breakdown],
  );
  const cacheHitRateLabel = useMemo(() => {
    const hitRate = ctx?.cacheHitRate;
    if (
      hitRate === null ||
      hitRate === undefined ||
      !Number.isFinite(hitRate) ||
      hitRate < CACHE_HIT_RATE_DISPLAY_THRESHOLD
    ) {
      return null;
    }
    return formatPercent(hitRate);
  }, [ctx?.cacheHitRate]);

  if (!ctx) return null;

  const percent = Math.min(
    Math.max(ctx.usedTokens / ctx.maxTokens, 0),
    1,
  );
  const summary = `${formatCompactToken(ctx.usedTokens)}/${formatCompactToken(
    ctx.maxTokens,
    0,
  )} (${formatPercent(percent)})`;
  const triggerLabel = t("chat.contextUsage", {
    used: formatCompactToken(ctx.usedTokens),
    total: formatCompactToken(ctx.maxTokens, 0),
  });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-label={triggerLabel}
        title={triggerLabel}
        data-chat-context-usage-trigger="true"
        onClick={() => setOpen((value) => !value)}
        className="flex size-7 shrink-0 items-center justify-center rounded-lg text-[var(--color-foreground-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]"
      >
        <ContextIcon percent={percent} />
      </button>
      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align="end"
        side="top"
        className="w-80 max-w-[calc(100vw-1.5rem)] rounded-xl p-3 shadow-[var(--shadow-status-panel)]"
      >
        <div className="space-y-3">
          <div className="space-y-2">
            <div className="mb-3 flex min-w-0 items-center gap-3">
              <span className="shrink-0 text-ui-base font-medium text-foreground">
                {t("chat.contextUsage.title")}
              </span>
              <span className="ml-auto shrink-0 text-right font-mono text-ui-sm text-foreground-subtle">
                {summary}
              </span>
            </div>
            {/* 分段进度条：按分项占比切分，颜色照 ZCode usage-chart 递减。 */}
            <div
              className="flex h-2 w-full overflow-hidden rounded-full bg-surface"
              role="progressbar"
              aria-valuenow={Math.round(percent * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={triggerLabel}
            >
              {segments.length > 0
                ? segments.map((segment, index) => (
                    <span
                      key={segment.source}
                      className="h-full min-w-0"
                      style={{
                        width: `${segment.percent * 100}%`,
                        backgroundColor:
                          BREAKDOWN_COLORS[
                            Math.min(index, BREAKDOWN_COLORS.length - 1)
                          ],
                      }}
                    />
                  ))
                : (
                    <span
                      className="h-full"
                      style={{
                        width: `${percent * 100}%`,
                        backgroundColor: "var(--color-brand)",
                      }}
                    />
                  )}
            </div>
          </div>

          {segments.length > 0 || cacheHitRateLabel ? (
            <>
              {segments.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="grid gap-1.5">
                    {segments.map((segment, index) => (
                      <div
                        className="flex min-w-0 items-center gap-2 text-ui-sm"
                        key={segment.source}
                      >
                        <span
                          aria-hidden="true"
                          className="size-2 shrink-0 rounded-sm border border-border"
                          style={{
                            backgroundColor:
                              BREAKDOWN_COLORS[
                                Math.min(index, BREAKDOWN_COLORS.length - 1)
                              ],
                          }}
                        />
                        <span className="min-w-0 truncate text-foreground-subtle">
                          {t(BREAKDOWN_LABEL_ID[segment.source])}
                        </span>
                        {/* 只展示占比（照 ZCode：分项 token 数会与顶部总量口径混读）。 */}
                        <span className="ml-auto min-w-10 shrink-0 text-right font-mono text-ui-sm tabular-nums text-foreground">
                          {formatPercent(segment.percent)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              {cacheHitRateLabel ? (
                <div
                  className={cn(
                    "flex items-center justify-between gap-3 text-ui-sm",
                    segments.length > 0 && "border-t border-border pt-3",
                  )}
                >
                  <span className="text-foreground-subtle">
                    {t("chat.contextUsage.cacheHitRate")}
                  </span>
                  <span className="font-mono text-ui-sm text-foreground">
                    {cacheHitRateLabel}
                  </span>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </MenuPopover>
    </>
  );
}

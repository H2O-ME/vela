import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ContextUsageBreakdownItem,
  SessionUsageState,
} from "@vela/shared";
import { useVelaStore } from "../store/StoreProvider.js";
import { t } from "../i18n/messages.js";
import { cn } from "../lib/cn.js";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.js";
import { Button } from "./ui/button.js";
import { formatContextWindow } from "./settings/SettingsControls.js";

/**
 * 上下文容量圆环与明细（移植 ZCode `chat-input-toolbar/contextUsage.tsx`
 * 的纯上下文部分 + `components/ai-elements/context.tsx` 的圆环几何）。
 *
 * 与 ZCode 的裁剪（照 Vela 数据面，如实说明）：
 * - ZCode 面板还含 Coding Plan / Start Plan 额度段——Vela 没有对应账单
 *   能力，不做；
 * - 复用非模态 Popover。悬停不会抢编辑器焦点，点击固定后可操作压缩。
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

// Intl.NumberFormat 构造开销大：容量圆环每次流式帧都会重算文案，按档位缓存实例。
const compactTokenFormatters = new Map<string, Intl.NumberFormat>();
function compactTokenFormatter(compact: boolean, maximumFractionDigits: number): Intl.NumberFormat {
  const key = `${compact ? "compact" : "standard"}:${maximumFractionDigits}`;
  let formatter = compactTokenFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(undefined, {
      notation: compact ? "compact" : "standard",
      maximumFractionDigits,
      minimumFractionDigits: 0,
    });
    compactTokenFormatters.set(key, formatter);
  }
  return formatter;
}

function formatCompactToken(value: number, maximumFractionDigits = 1): string {
  if (!Number.isFinite(value)) return "";
  return compactTokenFormatter(Math.abs(value) >= 1000, maximumFractionDigits).format(value);
}

const percentFormatter = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
  style: "percent",
});

function formatPercent(value: number): string {
  return percentFormatter.format(Math.max(0, Math.min(1, value)));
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
  const sessionId = useVelaStore((state) => state.activeSessionId);
  const running = useVelaStore((state) => state.control.canStop);
  const compactSession = useVelaStore((state) => state.compactSession);
  const [mode, setMode] = useState<"hover" | "pinned" | null>(null);
  const [feedback, setFeedback] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ctx = renderableWindow(usage);
  const open = mode !== null;
  useEffect(() => {
    setMode(null);
    setFeedback("");
    return () => clearTimeout(timer.current);
  }, [sessionId]);
  function hover(enter: boolean) {
    clearTimeout(timer.current);
    if (mode === "pinned") return;
    timer.current = setTimeout(() => setMode(enter ? "hover" : null), enter ? 220 : 130);
  }
  function toggle(next: boolean) {
    clearTimeout(timer.current);
    setMode(next ? "pinned" : null);
    setFeedback("");
  }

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
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={triggerLabel} data-chat-context-usage-trigger="true"
          onPointerEnter={(e) => { if (e.pointerType === "mouse") hover(true); }}
          onPointerLeave={() => hover(false)}
          onClick={(event) => { if (mode === "hover") { event.preventDefault(); toggle(true); } }}
          className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-hover hover:text-foreground",
            ctx.autoCompactThresholdTokens && ctx.usedTokens >= ctx.autoCompactThresholdTokens ? "text-warning" : "text-foreground-subtle")}>
          <ContextIcon percent={percent} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" collisionPadding={12} aria-label="上下文明细"
        onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={() => hover(false)}
        onOpenAutoFocus={(e) => { if (mode === "hover") e.preventDefault(); }}
        onCloseAutoFocus={(e) => { if (mode !== "pinned") e.preventDefault(); }}
        className="w-80 max-w-[calc(100vw-1.5rem)] rounded-xl p-3 shadow-[var(--shadow-status-panel)]">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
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
                        width: `${segment.percent * percent * 100}%`,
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
          <div className="flex flex-col gap-1.5 border-t border-border pt-3 text-ui-sm text-foreground-subtle">
            <div className="flex justify-between"><span>剩余窗口</span><span className="tabular-nums text-foreground">{formatContextWindow(Math.max(0, ctx.maxTokens - ctx.usedTokens)) ?? "0"} tokens</span></div>
            <div className="flex justify-between"><span>窗口来源</span><span className="text-foreground">{({ manual: "手动设置", provider: "供应商", catalog: "能力目录", estimate: "默认估算" })[ctx.windowSource ?? "estimate"]}</span></div>
            {ctx.autoCompactThresholdTokens != null && <div className="flex justify-between"><span>自动压缩阈值</span><span className="tabular-nums text-foreground">{formatContextWindow(ctx.autoCompactThresholdTokens)} tokens</span></div>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span role="status" className="mr-auto text-ui-xs text-foreground-subtle">{ctx.compacting ? "正在压缩上下文…" : feedback || (ctx.estimated ? "当前用量为估算值" : "按模型用量计算")}</span>
            <Button size="sm" variant="secondary" disabled={running || ctx.compacting || !sessionId}
              onClick={async () => {
                setFeedback("");
                const done = await compactSession();
                setFeedback(done ? "已压缩" : "未压缩，请检查历史或连接");
              }}>立即压缩</Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

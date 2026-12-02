import { useEffect, useMemo, useRef, useState } from "react";
import { CircleStop, MonitorActivity } from "lucide-react";
import type {
  EndedSubagentSummary,
  RunningSubagentSummary,
  SubagentProjectionState,
} from "@vela/shared";
import { cn } from "../lib/cn.js";
import { t } from "../i18n/messages.js";
import { useVelaStore } from "../store/StoreProvider.js";
import { MenuPopover } from "./ui/menu-popover.js";
import { formatWorkDuration } from "../lib/workDuration.js";
import type { FaceState } from "./workflow/workflowFaceMotion.js";
import {
  WorkflowAgentFace,
  agentColor,
  AgentResultBadge,
  type AgentResult,
} from "./workflow/WorkflowAgentFace.js";
import { SUBAGENT_WORKFLOW_COLOR } from "./settings/subagentsSettingsShared.js";
import { useToolPresentationCapabilities } from "./workflow/toolPresentationCapabilities.js";
import type { OpenSubagentSideTabRequest } from "../lib/sidePaneTabs.js";

/**
 * 子智能体活动胶囊（照 ZCode `ConversationStatusPanel` 的 activity StatusCapsule）。
 *
 * 这是 composer 上方状态行里的一枚药丸，与计划胶囊同形（h-8 圆角全圆、
 * 0.5px input 边框、input 底色 + backdrop-blur、composer 软阴影）。
 *
 * 可见呈现照 ZCode：
 * - **左侧图标槽**：有活动项时是头像组（每个运行中子代理一枚瓦片脸，
 *   按身份色 + 自身终态徽标）；无活动项但有历史时是结果徽标；否则是监视器图标；
 * - **文案**：有活动项 →「活跃中」；否则按结果 →「已完成」/「已停止」/「失败」；
 * - **计数**：活跃数 / 失败数 / 完成数（ZCode `activityCount` 同口径）；
 * - 点击展开：运行项逐条列出（头像 + 标题 + 已运行时长 + 停止按钮），
 *   已结束项按结果列出。
 *
 * 为什么读投影而不读 `subagent` 行：行会随历史折叠，且收官后不再变化；
 * 投影是"现在有几个在跑"的权威值（Host 侧 `SessionSubagentProjection` 维护）。
 *
 * 偏离 ZCode：没有工作流 run / 后台 Bash 两类活动项（Vela 两者都未实现），
 * 因此胶囊只表达子智能体这一种；也没有"已结束目录页"入口
 * （`ended` 只有尾部窗口，没有目录服务）。
 */

type ActivityResult = "completed" | "failed" | "stopped";

export function ConversationActivityCapsule({
  onOpenChildSession,
}: {
  onOpenChildSession?: (request: OpenSubagentSideTabRequest) => void;
}) {
  const subagents = useVelaStore((state) => state.subagents);
  const stopSubagent = useVelaStore((state) => state.stopSubagent);
  const [open, setOpen] = useState(false);
  const [stoppingIds, setStoppingIds] = useState<readonly string[]>([]);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const summary = useMemo(() => summarizeActivity(subagents), [subagents]);
  const avatarView = buildActivityAvatars(subagents, summary);
  // 没有任何活动也没有历史时整枚胶囊不出现（ZCode `empty:hidden` 同边界）。
  if (summary.total === 0) return null;

  const Icon = MonitorActivity;

  const handleStop = async (item: RunningSubagentSummary): Promise<void> => {
    const control = item.stopControl;
    if (!control) return;
    setStoppingIds((ids) =>
      ids.includes(item.childSessionId) ? ids : [...ids, item.childSessionId],
    );
    try {
      // 返回值 false = 代次过期 / 已结束：不改文案（终态由 Host 推回），
      // 只解除按钮 loading，让用户能再点（ZCode pendingSubagentStops 同语义）。
      await stopSubagent(control.taskId, control.executionId);
    } finally {
      setStoppingIds((ids) => ids.filter((id) => id !== item.childSessionId));
    }
  };

  const handleOpen = (
    item: RunningSubagentSummary | EndedSubagentSummary,
  ): void => {
    if (!onOpenChildSession) return;
    onOpenChildSession({
      childSessionId: item.childSessionId,
      subagentType: item.subagentType,
      title: item.title,
    });
  };

  return (
    // 胶囊是 `ComposerStatusRow` 里的一个 flex 兄弟（ZCode 把 todo / activity
    // 挂在同一行），行距由状态行统一承担，这里不再自带外层容器。
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        data-status-capsule="activity"
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex h-8 min-w-min max-w-64 items-center gap-1.5 rounded-full border-[0.5px] border-[var(--color-input-border)] bg-[var(--color-input)] pl-2 pr-2.5 text-ui-base text-[var(--color-foreground)] shadow-[var(--shadow-composer-soft)] backdrop-blur-md transition-colors hover:bg-[var(--color-surface-hover)]",
          summary.result === "failed" && "text-[var(--color-danger)]",
        )}
      >
        <span className="relative flex shrink-0 items-center justify-center">
          {avatarView.avatars.length > 0 ? (
            // 头像组照 ZCode：最多 3 枚按运行 → 终止态占位；展示顺序是
            // 已结束在左、运行中在右。每个头像带自己的终态徽标，互不遮挡
            // （后一枚整体置顶；ZCode 同款 zIndex 处理）。
            <span className="flex items-center">
              {avatarView.avatars.map((avatar, index) => (
                <span
                  key={avatar.key}
                  className="relative -ml-1.5 first:ml-0"
                  style={{ zIndex: index + 1 }}
                >
                  <ActivityAvatar
                    name={avatar.name}
                    state={avatar.state}
                    result={avatar.result}
                    className="size-4 min-h-4! min-w-4!"
                  />
                </span>
              ))}
            </span>
          ) : summary.failedOrStopped.length > 0 ? (
            <svg
              aria-hidden
              className="pointer-events-none size-4 overflow-visible"
              viewBox="0 0 20 20"
            >
              <AgentResultBadge result={summary.result} />
            </svg>
          ) : (
            <Icon className="size-4" aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 truncate">{summary.label}</span>
        {summary.count > 0 ? (
          <span className="shrink-0 text-ui-sm tabular-nums text-[var(--color-foreground-subtle)]">
            {summary.count}
          </span>
        ) : null}
      </button>

      <MenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        align="center"
        side="top"
        className="w-80 max-h-[min(60dvh,60vh)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl p-2 shadow-[var(--shadow-status-panel)]"
      >
        <ul className="flex flex-col gap-0.5">
          {summary.running.map((item) => (
            <ActivityRow
              key={item.childSessionId}
              item={item}
              stopping={stoppingIds.includes(item.childSessionId)}
              onOpen={onOpenChildSession ? () => handleOpen(item) : undefined}
              onStop={
                item.stopControl ? () => void handleStop(item) : undefined
              }
            />
          ))}
          {summary.failedOrStopped.map((item) => (
            <ActivityRow
              key={item.childSessionId}
              item={item}
              onOpen={onOpenChildSession ? () => handleOpen(item) : undefined}
            />
          ))}
        </ul>
      </MenuPopover>
    </>
  );
}

function ActivityAvatar({
  name,
  className,
  state = "scanning",
  result,
}: {
  name: string;
  className?: string;
  state?: FaceState;
  /** 终态徽标（`AgentResult` 闭集）；运行中不传。 */
  result?: AgentResult;
}) {
  const capabilities = useToolPresentationCapabilities();
  const configured = capabilities.agentColor?.(name);
  const color = configured
    ? SUBAGENT_WORKFLOW_COLOR[configured]
    : // 未配置时按名字散列；这是 ZCode「未配置颜色时按名字取 workflow 色」的兜底。
      agentColor(undefined, name);
  return (
    <WorkflowAgentFace
      avatarIndex={undefined}
      name={name}
      color={color}
      state={state}
      result={result}
      className={className}
    />
  );
}

function ActivityRow({
  item,
  stopping = false,
  onOpen,
  onStop,
}: {
  item: RunningSubagentSummary | EndedSubagentSummary;
  stopping?: boolean;
  onOpen?: () => void;
  onStop?: () => void;
}) {
  const running =
    item.status === "running" ||
    item.status === "waiting" ||
    item.status === "blocked";
  const endedStatus = running
    ? undefined
    : (item.status as "success" | "failed" | "cancelled");
  const startedAt = item.startedAt;
  const [now, setNow] = useState(() => Date.now());
  // 只在运行中按 1s 滴答（ZCode `SubagentStatusSection` 的 timer 同条件）：
  // 没有在跑的项就不产生定时器，静止界面不做无意义重渲染。
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const resultMap = {
    success: "completed",
    failed: "failed",
    cancelled: "stopped",
  } as const;
  const faceState = running
    ? item.status === "waiting" || item.status === "blocked"
      ? // 等待授权 / 等待子模型：不能转圈，用等待表情（ZCode 同判据）。
        "waiting"
      : "scanning"
    : endedStatus === "success"
      ? "content"
      : endedStatus === "failed"
        ? "sad"
        : "waiting";
  // `endedAt` 只存在于 ended 分支：先按 status 窄化再读，不从 union 上强取。
  const endedAt = running ? undefined : (item as EndedSubagentSummary).endedAt;

  return (
    <li
      className={cn(
        "group relative flex min-w-0 items-start gap-2 rounded-lg px-2 py-2",
        onOpen && "cursor-pointer hover:bg-[var(--color-hover)]",
      )}
      data-child-session-id={item.childSessionId}
      data-work-status={running ? "running" : endedStatus}
      onClick={onOpen}
    >
      <span className="pointer-events-none flex h-5 w-4 shrink-0 items-center justify-center">
        <ActivityAvatar
          name={item.subagentType}
          state={faceState}
          result={endedStatus ? resultMap[endedStatus] : undefined}
          className="size-4 min-h-4! min-w-4!"
        />
      </span>
      <div className="pointer-events-none flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="line-clamp-2 text-ui-base leading-5 text-[var(--color-foreground)]">
          {item.title}
        </span>
        {/* 照 ZCode `EndedActivityItem`：已结束项的 summary 与 title 不同时
            才显示（`line-clamp-2`），否则同一句会出现两遍。 */}
        {!running && item.summary && item.summary.trim() !== item.title.trim() ? (
          <span className="line-clamp-2 text-ui-sm text-[var(--color-foreground-subtle)]">
            {item.summary}
          </span>
        ) : null}
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-base">
          <span className="text-ui-sm tabular-nums text-[var(--color-foreground-subtle)]">
            {running
              ? formatWorkDuration(Math.max(0, now - (startedAt ?? now)))
              : endedAt !== undefined && startedAt !== undefined
                ? formatWorkDuration(Math.max(0, endedAt - startedAt))
                : ""}
          </span>
          {!running && endedStatus ? (
            <span className="text-ui-sm text-[var(--color-foreground-subtlest)]">
              {t(`chat.capsule.activity.${resultMap[endedStatus]}`)}
            </span>
          ) : null}
          {onStop ? (
            <button
              type="button"
              aria-busy={stopping}
              disabled={stopping}
              onClick={(event) => {
                // 整行是"打开详情"入口，停止必须自成一层且阻止冒泡（ZCode 同处理）。
                event.stopPropagation();
                onStop();
              }}
              className="pointer-events-auto ml-auto h-6 shrink-0 rounded-md px-1.5 text-ui-sm text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-50"
            >
              <span className="inline-flex items-center gap-1">
                <CircleStop className="size-3" aria-hidden="true" />
                {t("chat.statusPanel.runningStop")}
              </span>
            </button>
          ) : null}
        </span>
      </div>
    </li>
  );
}

/**
 * 胶囊头像组（照 ZCode `activityAvatars` 的占位规则）：
 * - 有运行项时，名额优先给运行/等待，再补已成功的头像；
 * - 没有任何运行项且整体结果是完成时，展示成功头像；
 * - 失败/停止时展示对应终态头像（各自徽标已表达结果）；
 * - 先按「运行优先」截前 3，再按「已结束在左」重排（ZCode 两步排序同款）。
 */
interface CapsuleAvatar {
  key: string;
  name: string;
  state: FaceState;
  result?: AgentResult;
}

function buildActivityAvatars(
  subagents: SubagentProjectionState,
  summary: ReturnType<typeof summarizeActivity>,
): { avatars: CapsuleAvatar[] } {
  const running: CapsuleAvatar[] = summary.running.map((item) => ({
    key: item.childSessionId,
    name: item.subagentType,
    state:
      item.status === "waiting" || item.status === "blocked"
        ? "waiting"
        : "scanning",
  }));
  const ended: CapsuleAvatar[] =
    summary.running.length > 0 || summary.result === "completed"
      ? (subagents.ended ?? [])
          .filter((item) => item.status === "success")
          .map((item) => ({
            key: item.childSessionId,
            name: item.subagentType,
            state: "content",
            result: "completed",
          }))
      : summary.failedOrStopped.map((item) => ({
          key: item.childSessionId,
          name: item.subagentType,
          state: item.status === "failed" ? "sad" : "waiting",
          result: item.status === "failed" ? "failed" : "stopped",
        }));
  return {
    avatars: [...running, ...ended]
      .slice(0, 3)
      .sort(
        (left, right) =>
          Number(right.result !== undefined) -
          Number(left.result !== undefined),
      ),
  };
}

/**
 * 胶囊文案与计数（照 ZCode `activityLabel` / `activityCount` 口径）。
 *
 * 结果优先级：失败 > 已停止 > 已完成——只要有一个失败就不能把整组说成完成。
 */
function summarizeActivity(subagents: SubagentProjectionState) {
  const running = subagents.running;
  const ended = subagents.ended ?? [];
  const failed = ended.filter((item) => item.status === "failed");
  const cancelled = ended.filter((item) => item.status === "cancelled");
  // 胶囊展开区只列"需要人看"的结束项：失败与停止。成功的子代理在时间线
  // 工具行与右侧 tab 里都有迹可循，堆进胶囊会把活动区变成日志。
  const failedOrStopped = [...failed, ...cancelled];
  const completedCount = ended.filter(
    (item) => item.status === "success",
  ).length;

  const result: ActivityResult =
    running.length > 0
      ? "completed"
      : failed.length > 0
        ? "failed"
        : cancelled.length > 0
          ? "stopped"
          : "completed";

  const label =
    running.length > 0
      ? t("chat.capsule.activity.running")
      : failed.length > 0
        ? t("chat.capsule.activity.failed")
        : cancelled.length > 0
          ? t("chat.capsule.activity.stopped")
          : t("chat.capsule.activity.completed");

  // 计数口径：活跃优先；否则失败数；否则完成数（ZCode activityCount 同式）。
  const count =
    running.length > 0
      ? running.length
      : failed.length > 0
        ? failed.length
        : completedCount;

  return {
    running,
    failedOrStopped,
    result,
    label,
    count,
    // total 用于"是否渲染胶囊"：有活动或有历史才出现。
    total: running.length + subagents.endedTotal,
  };
}

import { useEffect, useRef, type CSSProperties } from "react";
import { BASE_EXPRESSION, startFaceMotion, type FaceState } from "./workflowFaceMotion.js";
import { cn } from "../../lib/cn.js";

export { faceStateForToolStatus } from "./workflowFaceMotion.js";

/**
 * 瓦片脸（照 ZCode `components/workflow-timeline/WorkflowAgentFace.tsx` 移植）。
 *
 * ZCode 的圆角方块图标去掉 Z、加两只眼，就是子智能体的头像——药丸、名册格、
 * 侧栏折叠头像串共用同一张脸。身份是机身色：九个固定 HEX 按 `avatarIndex`
 * 取（缺席时按名字散列），状态只改表情，机身始终静止。
 *
 * 偏离：Vela 没有 workflow 运行图，因此没有完成徽标（`AgentResultBadge`）与
 * `outlineColor`；这两项只服务于 ZCode 的 workflow 节点。动画状态机逐字移植。
 */

/** ZCode 同款九色板（workflow 与身份头像共用色阶）。 */
export const FACE_COLORS = [
  "#54B9A6",
  "#F19D38",
  "#6464EF",
  "#885CF5",
  "#3C82F6",
  "#ED712E",
  "#EB4699",
  "#5BC67A",
  "#EA4045",
] as const;

/** 名字散列选色（31 进制取模 360 后映射到九色板）；只在没有 `avatarIndex` 时兜底。 */
export function avatarColor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return FACE_COLORS[hash % FACE_COLORS.length]!;
}

/** 代理的颜色：编号优先（九色环循环），缺席时退回名字散列。 */
export function agentColor(avatarIndex: number | undefined, name: string): string {
  if (avatarIndex === undefined) return avatarColor(name);
  return FACE_COLORS[
    ((avatarIndex % FACE_COLORS.length) + FACE_COLORS.length) % FACE_COLORS.length
  ]!;
}

const EXPRESSIONS = ["pill", "happy", "sleepy", "focused", "sad", "confused"] as const;

// 直接在 20 格内绘制参考眼型；共享左右起点，换脸时保持底部和视线位置。
function Eyes() {
  return (
    <g className="wf-face-eyes">
      <g className="wf-face-bounce">
        <g className="wf-face-lids">
          <g data-eye-expression="dots" fill="var(--wf-face-eye)">
            {[5, 10, 15].map((cx) => (
              <circle key={cx} cx={cx} cy={10} r={1.5} />
            ))}
          </g>
          {EXPRESSIONS.map((expression) => (
            <g key={expression} data-eye-expression={expression} fill="var(--wf-face-eye)">
              {[7, 13].map((x, i) => {
                if (expression === "pill" || expression === "confused") {
                  const short = expression === "confused" && i === 1;
                  return (
                    <rect
                      key={x}
                      x={x}
                      y={short ? 8 : 6}
                      width={4}
                      height={short ? 4 : 6}
                      rx={2}
                    />
                  );
                }
                const paths: Record<string, string> = {
                  happy: "M0 11 V8 A2 2 0 0 1 4 8 V11 Z",
                  sleepy:
                    i === 0 ? "M0 8 L4 7 V9 A2 2 0 0 1 0 9 Z" : "M0 7 L4 8 V9 A2 2 0 0 1 0 9 Z",
                  focused:
                    i === 0 ? "M0 6 L4 8 V10 A2 2 0 0 1 0 10 Z" : "M0 8 L4 6 V10 A2 2 0 0 1 0 10 Z",
                  sad:
                    i === 0 ? "M0 8 L4 6 V10 A2 2 0 0 1 0 10 Z" : "M0 6 L4 8 V10 A2 2 0 0 1 0 10 Z",
                };
                return <path key={x} transform={`translate(${x} 0)`} d={paths[expression]} />;
              })}
            </g>
          ))}
        </g>
        {/* 闭眼单独画横胶囊，避免纵向缩放把端部圆角压成细线。 */}
        <g className="wf-face-closed" fill="var(--wf-face-eye)">
          {[7, 13].map((x) => (
            <rect key={x} x={x} y={8} width={4} height={2} rx={1} />
          ))}
        </g>
      </g>
    </g>
  );
}

export function WorkflowAgentFace({
  avatarIndex,
  className,
  name,
  state,
  idle = false,
  motionPaused = false,
  color,
}: {
  avatarIndex: number | undefined;
  className?: string;
  name: string;
  /** 表情状态；`idle` 时忽略（设置页的空闲头像只眨眼与巡视）。 */
  state: FaceState;
  idle?: boolean;
  motionPaused?: boolean;
  /** 机身色（内置/用户 agent 的配置色）；缺席时按名字散列。 */
  color?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const resolvedState: FaceState = idle ? "idle" : state;
  useEffect(() => {
    const face = ref.current;
    if (!face) return;
    if (motionPaused) {
      // 静止态必须在清理后恢复当前表情，避免上一条 motion 的 outline 留在脸上。
      face.dataset.expression = BASE_EXPRESSION[resolvedState];
      face.dataset.motion = "idle";
      face.style.removeProperty("--wf-face-x");
      face.style.removeProperty("--wf-face-y");
      return;
    }
    return startFaceMotion(face, resolvedState);
  }, [resolvedState, motionPaused]);
  const style = { "--wf-face-body": color ?? agentColor(avatarIndex, name) } as CSSProperties;
  return (
    <svg
      aria-hidden
      className={cn("wf-face overflow-visible", className)}
      data-face-state={resolvedState}
      data-expression={BASE_EXPRESSION[resolvedState]}
      data-motion="idle"
      data-subagent-avatar
      ref={ref}
      style={style}
      viewBox="0 0 20 20"
    >
      {/* 描边复用本体路径，先画线再填充以保留 1px 外沿。 */}
      <rect
        className="wf-face-body"
        fill="var(--wf-face-body)"
        height={20}
        rx={7}
        width={20}
      />
      <Eyes />
    </svg>
  );
}

/** 集合入口不代表单个代理，使用同款静态中性头像。 */
export function SubagentCollectionIcon({ className }: { className?: string }) {
  return (
    <WorkflowAgentFace
      avatarIndex={undefined}
      name=""
      state="idle"
      idle
      color="var(--color-foreground-subtle)"
      className={className}
    />
  );
}

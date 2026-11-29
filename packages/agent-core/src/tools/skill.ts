import {
  DEFAULT_MAX_SKILL_BYTES,
  type SkillPort,
  type SkillPortEntry,
} from "@vela/shared";
import type { AgentTool, ToolContext, ToolResult } from "../tool.js";
import { errorResult, parseArgs } from "./input.js";
import { levenshteinDistance } from "./levenshtein.js";

/**
 * `Skill` 工具：把一份技能的说明加载进当前上下文。
 *
 * 逐条照 ZCode `apps/zcode-cli/packages/core/src/tool/handlers/skill.ts`
 * 移植。**只搬 Vela 有对应设施的部分**，已确认的省略见文件末尾。
 *
 * 照抄、容易"顺手改坏"的点：
 *
 * 1. **外壳逐字固定**，且空行会被全部丢弃（`.filter(line => line.length > 0)`）。
 *    这让输出在任何技能上都保持同一形状，模型按位置解析外壳是安全的。
 * 2. **`${CLAUDE_SKILL_DIR}` 与 `${ZCODE_SKILL_DIR}` 都替换**，替换只作用于正文，
 *    不作用于外壳行（否则 `Base directory` 行会被二次替换成自身）。
 * 3. **未知技能给近似建议**，阈值 2、长度差 > 2 直接跳过、距离相同取靠前者。
 *    ZCode 的候选集是 `qualifiedName` + `name`；Vela 没有插件前缀，只有 `name`。
 * 4. **`args` 被 schema 接受但 handler 不使用**。ZCode 也一样（`skill.ts:93`
 *    只解构 `skill`）：参数是给"用户通过斜杠命令调用"的路径用的，
 *    模型调用本工具时不该有参数语义。保留字段是为了让模型能表达
 *    "带着这个任务读一遍技能"，但当前不拼接——这一点在 description 里
 *    不做承诺，避免模型期待它生效。
 */

/** `Skill` 工具的输入（ZCode `SkillCurrentInputSchema`）。 */
export interface SkillToolInput {
  skill: string;
  args?: string;
  /** 旧版的 `name` 字段仍被接受（ZCode `SkillInputSchema` 的 union）。 */
  name?: string;
}

const SKILL_TOOL_DESCRIPTION = `Invoke a skill.

A skill is a packaged set of instructions the user or project has set up for a particular kind of task (deploy steps, a review checklist, a repo-specific workflow). Available skills appear in a system-reminder listing with one-line descriptions. When the task at hand is one a listed skill covers, call this tool first — the skill's instructions load into the turn for you to follow in place of your default approach. Users may also ask for one by name (\`/<name>\`, or "slash command"); that's a request to invoke it.

- \`skill\`: exact name from the listing, no leading slash.
- \`args\`: optional arguments to pass through.

Only names from the listing (or that the user typed explicitly) are valid. Built-in commands (\`/help\`, \`/clear\`, …) aren't skills. If a \`<command-name>\` block is already present this turn, the skill is loaded — follow it directly rather than calling again.`;

/**
 * 暴露给模型的 JSON Schema：逐字照 ZCode `contracts/src/tools/skill.ts:19`
 * 锁定的生成结果（`required: ["skill"]`、只含 `skill` / `args`）。
 *
 * 旧字段 `name` **不放进这里**：ZCode 同样只在运行期 union 里兼容它
 * （`SkillInputSchema`），对模型只暴露标准字段，避免模型看到两个同义字段
 * 后随机选一个。运行期仍接受 `name`（见 `parseSkillInput`）。
 */
const SKILL_TOOL_INPUT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    skill: {
      description:
        "The name of a skill from the available-skills list. Do not guess names.",
      type: "string",
    },
    args: { description: "Optional arguments for the skill", type: "string" },
  },
  required: ["skill"],
  additionalProperties: false,
} as const;

/** 建议阈值（ZCode `skill.ts:46`）。 */
const SKILL_SUGGESTION_MAX_DISTANCE = 2;

/** 解析入参：`skill` 优先，其次旧字段 `name`。 */
function parseSkillInput(args: unknown): string {
  const input = parseArgs(args);
  const raw = typeof input.skill === "string" ? input.skill : input.name;
  if (typeof raw !== "string") {
    throw new Error("Missing required string field: skill");
  }
  // ZCode `validateInput` 对空串（含纯空白）单独报"格式非法"。
  if (raw.trim().length === 0) {
    throw new Error(`Invalid skill format: ${raw}`);
  }
  return raw;
}

/**
 * `${CLAUDE_SKILL_DIR}` / `${ZCODE_SKILL_DIR}` 展开。
 *
 * 技能正文里写 `${CLAUDE_SKILL_DIR}/scripts/run.sh` 是 Claude Skills 的惯例；
 * ZCode 同时支持两个变量名，因为迁移过来的技能两种写法都有。
 * Vela 照抄两个名字，**只替换正文**（不替换外壳行）。
 */
export function expandSkillContextVariables(
  content: string,
  baseDirectory: string,
): string {
  return content.replace(
    /\$\{(CLAUDE_SKILL_DIR|ZCODE_SKILL_DIR)\}/gu,
    baseDirectory,
  );
}

/**
 * 未知技能的提示：有足够近的名字时给出建议。
 *
 * 照 ZCode `skill.ts:167-204` 的 `unknownSkillFailure`：
 * - 候选来自**当前工作目录**的技能集合（不是全量），读失败时只报找不到；
 * - 候选顺序按发现顺序（Vela 已排序 name → scope → path）；
 * - `bestDistance` 初值是阈值 + 1；只有 `distance < bestDistance` 才更新，
 *   所以**距离相同保留先出现的那个**。
 */
async function unknownSkillMessage(
  requested: string,
  port: SkillPort,
  workingDirectory: string,
): Promise<string> {
  // 建议只是附加信息：读目录失败时只报找不到。
  const entries = await port
    .discoverSkills({ workingDirectory })
    .catch(() => [] as SkillPortEntry[]);
  let bestMatch: string | undefined;
  let bestDistance = SKILL_SUGGESTION_MAX_DISTANCE + 1;
  for (const entry of entries) {
    const candidate = entry.name;
    // 目录里有同名项但端口仍找不到（读正文时文件刚被删除等）：不提示同一个名字。
    if (candidate === requested) continue;
    // 长度差超过阈值时距离必然超过阈值，先剪枝避免无意义的 O(n*m)。
    if (
      Math.abs(candidate.length - requested.length) >
      SKILL_SUGGESTION_MAX_DISTANCE
    ) {
      continue;
    }
    const distance = levenshteinDistance(requested, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestMatch = candidate;
    }
  }
  if (bestMatch) {
    return `Unknown skill: ${requested}. Did you mean ${bestMatch}?`;
  }
  return `Unknown skill: ${requested}`;
}

export function createSkillTool(port: SkillPort): AgentTool {
  return {
    name: "Skill",
    description: SKILL_TOOL_DESCRIPTION,
    inputSchema: SKILL_TOOL_INPUT_SCHEMA,
    // 加载说明是纯读，且不写 readFileState 以外的共享状态。
    sideEffect: "read",
    concurrentSafe: true,
    // ZCode metadata 与 permission 两层都是 needsApproval: false：
    // 读本地说明不改外部世界，询问权限只会打断"按提示词执行"的流程。
    needsApproval: false,
    async invoke(args, context: ToolContext): Promise<ToolResult> {
      let requested: string;
      try {
        requested = parseSkillInput(args);
      } catch (error) {
        return errorResult(
          error instanceof Error ? error.message : String(error),
        );
      }

      try {
        const loaded = await port.loadSkill({
          name: requested,
          workingDirectory: context.rootPath,
          maxBytes: DEFAULT_MAX_SKILL_BYTES,
        });
        // 外壳与空行过滤逐字照 ZCode `skill.ts:141-154`。
        const lines = [
          `<skill_content name="${loaded.name}">`,
          `# Skill: ${loaded.name}`,
          "",
          expandSkillContextVariables(loaded.content, loaded.baseDirectory),
          "",
          `Base directory for this skill: ${loaded.baseDirectory}`,
          "Relative paths in this skill are relative to this base directory.",
          loaded.truncated ? "[Skill content truncated]" : "",
          "</skill_content>",
        ].filter((line) => line.length > 0);
        return { text: lines.join("\n") };
      } catch {
        // 端口以抛错表达"找不到"；这里把它转成带建议的工具错误，
        // 让模型能自己修正名字重试，而不是让整轮失败。
        return errorResult(
          await unknownSkillMessage(requested, port, context.rootPath),
        );
      }
    },
  };
}

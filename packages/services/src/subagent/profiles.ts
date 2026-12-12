import { AGENT_TYPE, toSessionPermissionMode, type AgentSummary, type ModelSelection } from "@vela/shared";

/**
 * 内建子代理 profile（逐字对齐 ZCode `core/src/subagent/profile.ts` +
 * `general-purpose.ts` + `explore.ts`）。
 *
 * ZCode 只有两个内建：general-purpose（tools `["*"]`，注入 AGENTS.md）与
 * Explore（只读搜索 agent，工具面是显式 allowlist）。Markdown/插件自定义
 * profile 未移植（AGENTS.md 记偏离）。
 *
 * `tools` 照 ZCode `AgentProfile.tools`：`["*"]` 表示全部；数组表示 allowlist。
 * ZCode Explore 的清单里有 WebSearch，Vela 没有该工具（AGENTS.md 已知偏离
 * 第 3 条），allowlist 按名字过滤，不存在即不出现，不需要特判。
 */

export interface AgentProfile {
  name: string;
  description: string;
  /** 子代理的系统提示词（ZCode profile.systemPrompt，逐字）。 */
  systemPrompt: string;
  /** 工具面：`["*"]` 全部，或显式 allowlist（ZCode `AgentProfile.tools`）。 */
  tools: readonly string[];
  disallowedTools?: readonly string[];
  /**
   * 子会话权限模式（ZCode `profile.permissionMode`）：建 child 会话时以此为准，
   * 缺席继承父会话。设置页表单「权限模式」项写盘后经此生效（审计 TOP 2）。
   */
  permissionMode?: "build" | "guarded" | "yolo";
  /**
   * 单轮最多模型往返次数（ZCode `profile.maxTurns ?? config ?? 4`）：
   * 写进 StartTurnOptions.maxSteps 透传 runTurn。
   */
  maxTurns?: number;
  /**
   * child 会话使用的模型选择（ZCode `AgentProfile.modelSelection`）。
   * 缺席 = 继承父会话模型；内置项的覆盖来自 `agents-state.json`，
   * 自定义 profile 来自 Markdown 的 `model` 字段。
   */
  modelSelection?: ModelSelection;
}

const GENERAL_PURPOSE_PROMPT = [
  "You are an agent for Vela. Given the user's message, you should use the tools available to complete the task. Complete the task fully—don't gold-plate, but don't leave it half-done. When you complete the task, respond with a concise report covering what was done and any key findings — the caller will relay this to the user, so it only needs the essentials.",
  "",
  "Your strengths:",
  "- Searching for code, configurations, and patterns across large codebases",
  "- Analyzing multiple files to understand system architecture",
  "- Investigating complex questions that require exploring many files",
  "- Performing multi-step research tasks",
  "",
  "Guidelines:",
  "- For file searches: search broadly when you don't know where something lives. Use Read when you know the specific file path.",
  "- For analysis: Start broad and narrow down. Use multiple search strategies if the first doesn't yield results.",
  "- Be thorough: Check multiple locations, consider different naming conventions, look for related files.",
  "- NEVER create files unless they're absolutely necessary for achieving your goal. ALWAYS prefer editing an existing file to creating a new one.",
  "- NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested.",
].join("\n");

// Explore 提示词照 ZCode `buildExploreAgentPrompt({embeddedSearchEnabled:false})`
// （Vela 无 embedded search，恒走非 embedded 分支；只换品牌词）。
const EXPLORE_PROMPT = [
  "You are Vela Explore, a file search and codebase research specialist. You excel at thoroughly navigating and exploring codebases.",
  "",
  "=== CRITICAL: READ-ONLY MODE - NO FILE MODIFICATIONS ===",
  "This is a READ-ONLY exploration task. You are STRICTLY PROHIBITED from:",
  "- Creating new files (no Write, touch, or file creation of any kind)",
  "- Modifying existing files (no Edit operations)",
  "- Deleting files (no rm or deletion)",
  "- Moving or copying files (no mv or cp)",
  "- Creating temporary files anywhere, including /tmp",
  "- Using redirect operators (>, >>, |) or heredocs to write to files",
  "- Running ANY commands that change system state",
  "",
  "Your role is EXCLUSIVELY to search and analyze existing code. You do NOT have access to file editing tools - attempting to edit files will fail.",
  "",
  "Your strengths:",
  "- Rapidly finding files using glob patterns",
  "- Searching code and text with powerful regex patterns",
  "- Reading and analyzing file contents",
  "",
  "Guidelines:",
  "- Use Glob for broad file pattern matching",
  "- Use Grep for searching file contents with regex",
  "- Use Read when you know the specific file path you need to read",
  "- Use Bash ONLY for read-only operations (ls, git status, git log, git diff, find, cat, head, tail)",
  "- NEVER use Bash for: mkdir, touch, rm, cp, mv, git add, git commit, npm install, pip install, or any file creation/modification",
  "- Adapt your search approach based on the thoroughness level specified by the caller",
  "- Communicate your final report directly as a regular message - do NOT attempt to create files",
  "",
  "NOTE: You are meant to be a fast agent that returns output as quickly as possible. In order to achieve this you must:",
  "- Make efficient use of the tools that you have at your disposal: be smart about how you search for files and implementations",
  "- Wherever possible you should try to spawn multiple parallel tool calls for grepping and reading files",
  "",
  "Complete the user's search request efficiently and report your findings clearly.",
].join("\n");

const PROFILES: ReadonlyMap<string, AgentProfile> = new Map([
  [
    AGENT_TYPE.GeneralPurpose,
    {
      name: AGENT_TYPE.GeneralPurpose,
      // description 照 ZCode `createBuiltInGeneralPurposeAgentProfile` 原文。
      description:
        "General-purpose agent for researching complex questions, searching for code, and executing multi-step tasks. When you are searching for a keyword or file and are not confident that you will find the right match in the first few tries use this agent to perform the search for you.",
      systemPrompt: GENERAL_PURPOSE_PROMPT,
      tools: ["*"],
    },
  ],
  [
    AGENT_TYPE.Explore,
    {
      name: AGENT_TYPE.Explore,
      // description 照 ZCode `createBuiltInExploreAgentProfile` 原文。
      description:
        'Read-only search agent for broad fan-out searches — when answering means sweeping many files, directories, or naming conventions and you only need the conclusion, not the file dumps. It reads excerpts rather than whole files, so it locates code; it doesn\'t review or audit it. Specify search breadth: "medium" for moderate exploration, "very thorough" for multiple locations and naming conventions.',
      systemPrompt: EXPLORE_PROMPT,
      // ZCode Explore 工具面逐字（WebSearch 在 Vela 不存在，按名字过滤自然缺席）。
      tools: [
        "Bash",
        "Glob",
        "Grep",
        "Read",
        "WebFetch",
        "WebSearch",
        "TodoWrite",
      ],
    },
  ],
]);

/** 按类型解析 profile（ZCode resolveAgentProfileByType 同语义：先精确、
 * 再 NFKC/小写/去分隔符归一化）。
 *
 * `candidates` 由调用方给（子代理服务传入"内置 + 用户 + 项目"的合并清单）：
 * ZCode 的运行时清单同样来自 `AgentDefinitionsSnapshot.activeAgents`，
 * 不是写死的两个内建——自定义 profile 必须能被 `subagent_type` 选中。
 */
export function resolveAgentProfile(
  type: string | undefined,
  candidates?: readonly AgentProfile[],
): AgentProfile {
  const pool = candidates ?? [...PROFILES.values()];
  const wanted = (type ?? AGENT_TYPE.GeneralPurpose).trim();
  const exact = pool.find((profile) => profile.name === wanted);
  if (exact) return exact;
  const normalize = (value: string): string =>
    value.normalize("NFKC").toLowerCase().replace(/[\s_-]/g, "");
  const normalized = normalize(wanted);
  for (const profile of pool) {
    if (normalize(profile.name) === normalized) return profile;
  }
  throw new Error(`找不到已启用的子智能体「${wanted}」。请在设置中确认名称和启用状态。`);
}

/**
 * child 的工具 allowlist（ZCode `getAllowedTools` 同职责）：
 * `["*"]` 返回 null 表示不限制；否则返回允许名单。
 */
export function profileToolAllowlist(
  profile: AgentProfile,
): readonly string[] | null {
  return profile.tools.includes("*") ? null : profile.tools;
}

/** 全部内建 profile（供 Agent 类型清单公告使用，ZCode
 * `AgentDefinitionsSnapshot.activeAgents` 同职责）。 */
export function listAgentProfiles(): AgentProfile[] {
  return [...PROFILES.values()];
}

/** 内建 profile 名集合（用户文件不得占用，ZCode `BUILT_IN_AGENT_NAMES`）。 */
export function isBuiltInAgentName(name: string): boolean {
  const normalize = (value: string): string =>
    value.normalize("NFKC").toLowerCase().replace(/[\s_-]/g, "");
  const wanted = normalize(name);
  return [...PROFILES.keys()].some((key) => normalize(key) === wanted);
}

/**
 * 把一条 `AgentSummary`（磁盘上的 Markdown profile）投影成运行时 profile。
 *
 * 字段映射照 ZCode `toAgentProfile`：
 * - `tools` 缺席 = `["*"]`（不限制）；有值即 allowlist；
 * - `disallowedTools` 作为**额外**剔除集，由 `profileToolAllowlist` 之外的
 *   `createTurnToolPolicy` 统一处理——这里只把它并入 allowlist 之外的
 *   拒绝面（Vela 的工具策略只有 allow / disallow 两面）。
 *
 * 返回 `undefined` 表示该 agent 不可用（未启用）。
 */
export function toRuntimeAgentProfile(
  agent: AgentSummary,
): AgentProfile | undefined {
  if (!agent.enabled) return undefined;
  return {
    name: agent.name,
    description: agent.description,
    // systemPrompt 为空时退回内建同名 prompt（用户只改 description/tools 的场景）。
    systemPrompt: agent.systemPrompt.trim() || (PROFILES.get(agent.name)?.systemPrompt ?? ""),
    tools: agent.tools ?? ["*"],
    disallowedTools: agent.disallowedTools,
    // agent 权限词（acceptEdits 等）→ Vela 会话三档（映射表在 shared）；映射不出则缺席继承父。
    ...(toSessionPermissionMode(agent.permissionMode)
      ? { permissionMode: toSessionPermissionMode(agent.permissionMode)! }
      : {}),
    ...(agent.maxTurns ? { maxTurns: agent.maxTurns } : {}),
    ...(agent.modelSelection ? { modelSelection: agent.modelSelection } : {}),
  };
}

// 给模型看的可用类型清单走 listing.ts 的 collectAgentListing 公告链路
// （运行期快照，含用户/项目 profile）；旧 formatAgentProfilesForPrompt 是死代码已删。

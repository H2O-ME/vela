import type {
  McpPort,
  ModelSelection,
  SkillPort,
  SubagentPort,
  TurnHeaderOrigin,
} from "@vela/shared";
import type { MicrocompactPolicyConfig, ModelProvider } from "@vela/agent-core";
import type { SessionRepository } from "./session-repository.js";
import type { ProjectRepository } from "./project-repository.js";
import type { AttachmentContentReader } from "./attachment-store.js";
import type { SkillsListingAnnouncerFactory } from "./skills/announcement.js";
import type { ISkillsService } from "./skills/contract.js";
import type { AgentListingAnnouncerFactory } from "./subagent/listing.js";

/**
 * SessionRuntime 的外部依赖（装配层注入）。
 *
 * 从 `session-runtime.ts` 拆出（行数上限）：这里只有契约，没有状态机；
 * 单独成文件后 runtime 只保留编排，装配层也能单独引用这个形状。
 */
export interface SessionRuntimeDeps {
  sessions: SessionRepository;
  projects: ProjectRepository;
  createProvider(input: {
    providerId: string;
    modelId: string;
    baseUrl: string | null;
    apiKey: string | null;
    kind: string;
    /** 推理档位（ZCode `ModelSelection.options.reasoningLevel`），缺席=不覆写。 */
    reasoningLevel?: string;
  }): ModelProvider;
  resolveProviderConfig(providerId: string, modelId: string): {
    baseUrl: string | null;
    apiKey: string | null;
    kind: string;
  } | null;
  resolveModelLimits?: (model: ModelSelection) => {
    contextWindow: number | null; maxOutputTokens?: number;
    windowSource: "provider" | "manual" | "catalog" | "estimate";
  } | null;
  /** 模型声明的上下文窗口；缺省时压缩策略用 200k 兜底。 */
  resolveContextWindow?: (model: ModelSelection) => number | null;
  /** 模型最大输出 token（ZCode maxOutputTokens.max）；缺省时压缩预留用 32k 上限。 */
  resolveMaxOutputTokens?: (model: ModelSelection) => number | null;
  /**
   * MCP 端口（可选）。
   *
   * runtime 只认得 `McpPort` 契约，不认识 SDK 与适配器 —— 装配层负责注入。
   * 每轮开始重新读取工具清单：服务器可能在运行期间增减工具
   * （`notifications/tools/list_changed`），缓存跨轮会让模型一直看不到新工具。
   */
  mcp?: McpPort;
  /** 技能：端口注册 `Skill` 工具；公告工厂决定清单如何写进历史。 */
  skills?: {
    port?: SkillPort;
    buildPromptContext?: ISkillsService["buildPromptContext"];
    announcerFactory?: SkillsListingAnnouncerFactory;
  };
  /**
   * 子代理端口（可选，照 ZCode `subagent.enabled` 门控）：存在才向模型暴露
   * `Agent`/`Task`。runner（SubagentService）由装配层构造并绑定本 runtime。
   */
  subagentPort?: SubagentPort;
  /**
   * 停止一个后台子代理（ZCode `stopSubagent` 命令的宿主化）。
   *
   * 与 `subagentPort` 分开声明：端口是 agent-core 的契约（工具层调用），
   * 而"用户从状态面板停掉"是 UI 意图，装配层注入实现后由 AgentService 调用。
   * 缺席时 `stopSubagent` 返回 `stopped: false`，UI 不伪造成功。
   */
  stopSubagent?: (
    taskId: string,
    executionId: string,
  ) => Promise<{ stopped: boolean }>;
  /**
   * Agent 类型清单公告（ZCode `subagent/listing.ts`）：与技能公告同一时机，
   * 把"当前可用的子代理类型"写进一条 systemReminder 行。
   */
  subagent?: {
    announcerFactory?: AgentListingAnnouncerFactory;
  };
  /**
   * 附件内容读取（图片 → base64、文本 → 字符串）。Host 注入 AttachmentStore；
   * 当前输入的附件无法读取时向用户报错；旧消息里缺失的附件跳过，允许继续会话。
   */
  attachmentReader?: AttachmentContentReader;
  /** 轮内 microcompact 策略；enabled !== true 即关闭（ZCode config.microcompact 同职责）。 */
  microcompactPolicy?: MicrocompactPolicyConfig;
  /**
   * 用户主目录（自定义命令发现要扫 `~/.zcode/commands` 与 `~/.agents/commands`）。
   * 不直接用 `os.homedir()`：装配层注入，测试可指到临时目录（与技能发现同纪律）。
   */
  homeDirectory?: string;
  /**
   * 插件自定义命令根（启用插件的 `commands/` 目录）。
   *
   * 由 Host 在构造 runtime 时注入插件服务的投影；命令展开时排在全部
   * 用户/工作区根之后，与斜杠目录发现同序。缺席 = 无插件命令（测试装配）。
   */
  pluginCommandRoots?: () => Promise<
    Array<{ path: string; pluginId: string }>
  >;
}

/**
 * `startTurn` 的扩展选项（子代理与后台通知专用；普通回合全部缺席）。
 *
 * - `origin`：turnHeader 来源。子代理完成通知以 `backgroundResult` 开轮
 *   （ZCode `persistBackgroundTaskNotificationBatch` 的 synthetic user 同语义），
 *   UI 据此渲染后台卡而不是用户气泡。
 * - `systemPromptAppend`：profile 系统提示词（ZCode child runtime 的 profile prompt）。
 * - `allowToolNames`：profile 显式工具名单（ZCode `AgentProfile.tools`；
 *   缺席 = `["*"]` 不限制）。派发工具对 auxiliary 会话另行强制剔除。
 */
export interface StartTurnOptions {
  /** Consumed atomically with the first userInput row for queued turns. */
  queueItemId?: string;
  modelSelection?: ModelSelection;
  origin?: TurnHeaderOrigin;
  /**
   * goal 续跑轮的目标身份（ZCode `executeTurnCommand` 的 `targetId` 同职责）：
   * 轮开始/收尾的跑动记账只认这个 id，与会话当前目标不一致时不落账。
   */
  goalTargetId?: string;
  /**
   * 展开后的模型输入（ZCode `displayInput` 的反向：`/init` 与自定义命令）。
   *
   * 用户行仍存原文 `text`（展示、标题、编辑都用原文），只有喂给模型的
   * `userInput` 用展开文本。缺席时与 `text` 相同——普通轮零行为变化。
   */
  modelInput?: string;
  systemPromptAppend?: string;
  allowToolNames?: readonly string[];
  disallowToolNames?: readonly string[];
  /**
   * 本轮最多模型往返次数（ZCode `profile.maxTurns`）：子代理 profile 声明后
   * 透传给 runTurn.maxSteps；普通轮缺席不限。超限以 AgentStepLimitError 收口。
   */
  maxSteps?: number;
  /**
   * 子代理会话的对外交互归属（ZCode `ChildClientPortsContext` 的 Vela 子集）。
   *
   * 只有 auxiliary 会话才允许出现：`parentSessionId` 刻意**不在**这里——
   * 它由 runtime 从会话行读（ZCode 注释："parentSessionId 由父自己填，
   * 调用方给不了错的值"）。
   */
  subagentInteraction?: {
    agentId: string;
    agentType: string;
    description: string;
    parentToolCallId?: string;
    parentTurnId?: string;
  };
}

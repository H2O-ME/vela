# ZCode 对齐偏离清单

> 2026-12-04 PR #1 合并后，根 `AGENTS.md` 改为入库的协作约定；本文件保留此前
> 根 `AGENTS.md` 的「已知偏离 ZCode」清单，供后续对齐批次参考。
> 2026-12-05 起本文件随源码入库，作为后续对齐批次的纪律与差距基线。

最高优先级原则：**Vela 的架构、目录、协议、命名、校验方式一律对齐 `D:/web/zcode-ui-reference`。**

## ZCode 对照表

| 要做的事 | 读 ZCode 的这里 |
| --- | --- |
| 服务契约 / ServiceDescriptor | `packages/services/src/descriptors.ts`、`packages/services/src/*/contract.ts` |
| 频道名注册表 | `packages/shared/src/channels.ts` 的 `ServiceChannels` |
| 服务注册与暴露 | `packages/services/src/collection.ts` 的 `ServiceCollection` |
| RPC 内核（ChannelServer/Client） | `packages/rpc/src/channelServer.ts`、`channelClient.ts`、`channels.shared.ts` |
| 服务自动代理 | `packages/rpc/src/proxy-channel.ts` 的 `ProxyChannel` |
| 进程内传输 | `packages/rpc/src/protocol.ts` 的 `MessagePortProtocol` |
| 客户端组装服务 | `packages/client/src/remoteServiceAccess.ts` |
| Host 侧暴露策略 | `packages/desktop/src/host/windowHostAttachmentRpcPolicy.ts` |
| 事件 / 可释放资源 | `packages/rpc/src/foundation.ts` |
| 会话切换 / 订阅保活 | `packages/ui/src/v4/sessionDataLayer.ts`、`v4/SessionPane.tsx` 的 lease effect |
| 会话滚动记忆 | `packages/ui/src/v4/ConversationTimeline.tsx` 的 `scrollMemoryKey` |
| 主对话流行渲染 | `packages/ui/src/v4/ConversationTurnGroup.tsx`、`v4/ConversationRowView.tsx`、`components/ai-elements/reasoning.tsx`、`components/ai-elements/message.tsx`、`ToolCallBlocks/renderers/*` |
| 架构策略与检查器 | `architecture-policy.yaml`、`scripts/architecture/*.mjs` |
| UI 设计规范 | `DESIGN.md` |
| 架构治理流程 | `.agents/skills/architecture-governance/SKILL.md` |

## 已知偏离（按优先级）

1. **权限规则引擎**（高）：Vela 只有会话级三档模式（`build` / `guarded` / `yolo`）
   + `allow|deny` + 会话级规则。`guarded` 的"有风险"按 `sideEffect === "execute"`
   判定。已实现：会话级 `ruleContent` 粒度（`permissionRuleScope`，WebFetch 走
   `domain:host`，规则带 `match: "exact"`）、Edit 规则命中 Write、审批选项由 Host
   生成、审批卡照 ZCode `PermissionDialog`。ZCode 仍有完整规则匹配引擎
   （glob / `escalate|modify`）与持久化 `permissionUpdates`（跨会话），Vela 未实现。
   外部路径只读授权（PR #1）：`ExternalReadScope` + `requestExternalRead`，
   授权是一次性的，不落会话规则。
2. **MCP**（中）：配置管理服务 + 设置页分区、stdio/http/sse、`tools/list_changed`、
   探活+重连（`revalidateServer`）、failureKind 分类与技术详情 popover。
   仍无 OAuth、连接池租约、resource 订阅/elicitation/插件 UI。
3. **工具集**（中）：Read/Write/Edit/Glob/Grep/Bash/TodoRead/TodoWrite/WebFetch。
   WebFetch 已按 ZCode 移植（URL 校验、egress guard、同主机重定向、10MB、html→md、
   缓存）。偏离：无辅助小模型提炼、无 artifactStore/trace/preapproved URL。
   ZCode 还有 Agent/ApplyPatch/Workflow 工具，Vela 未实现。
   PR #1：工作区外读取走 `resolveReadablePath`（realpath + 授权），写入仍夹在根内
   （`resolveWritablePath`，含硬链接与符号链接复核）。
4. **执行调度**（中）：`concurrentSafe` 只读工具并行（最多 4）。ZCode 还有依赖分组、
   并行写与租约控制。
5. **上下文管理**（中）：自动压缩（preflight-v1 阈值、输出预留、13k 安全缓冲）、
   microcompact（LocalToolResultClear + 跨轮持久化）、`/compact`。
   摘要输出上限取 `resolveOutputReserve`（ZCode `capCompactSummaryMaxOutputTokens`）。
   仍缺：mid-turn 自动压缩、reactive 压缩、hooks、system reminders。
6. **历史水合**（已对齐）：`toChatHistory`/`hydrateChatHistory`（PR #1 引入
   `HydratedChatHistory.retainedTurn`，压缩边界不再按最后一条 user 猜）。
7. **RPC 协议**（中）：Ready 握手、错误重建、passthrough 白名单、`rpc.cancel`。
   仍无 `getDelayedChannel`、flow control。
8. **服务层持久化**（中）：事务包裹、软删除 + 永久删除预检、三实体变更事件。
   Provider 密钥 scrypt（非 keyring）；terminal id 无作用域校验；MCP 配置全局。
9. **桌面**（低）：窗口状态持久化、Windows 遮挡重绘、OpenPath 确认、多 tab 终端、
   renderer reload Host 重连。PR #1：Windows 安装向导 + 迁移 0009 + 会话恢复。
10. **Provider**（中）：重试分类链、退避、流式边界重试、零输出补全、
    output-token continuation。未用 OpenAI Responses。
11. **文件树 / 只读预览**（中）：懒加载树、watcher、Git 装饰、workspace 搜索、
    图片/媒体/代码预览。仍缺 PDF/Office、右键菜单、拖拽到会话。
12. **侧栏与 composer 交互**（中）：命令中心已按 ZCode 移植（三 scope、历史、
    多 token 高亮、应用级 Ctrl/Cmd+K）；输入路由/队列/Esc 停止/历史/附件/
    模型与权限菜单/子代理活动胶囊均已对齐。
    完全访问确认收口到 `store/yoloConfirmation.ts` + `ComposerYoloConfirmation`
    （照 ZCode `useYoloModeConfirmation` + `confirmDialogStore`），快捷键与菜单
    共用同一入口，必勾免责声明，作用域切换作废。
    工具栏快捷键显式 Ctrl、拒绝 Alt/repeat/IME（照 ZCode `shortcutCommands.ts`）。
13. **设置页**（中）：整页设置（常规/外观/模型/MCP/技能/子智能体/归档）、
    dirty 出口确认、静态搜索、`role="dialog"` 门控。
14. **消息 Markdown / Mermaid**（低）：Streamdown + 表格 + 代码块 + Mermaid 预算门禁
    与预览弹窗。
15. **composer 输入助手 / 附件与多模态**（中）：@ 文件（服务端索引打分）、`/` 本地
    命令、图片与文本附件、粘贴/拖拽。无 PDF/音视频附件。
16. **轮导航 / 文件变更与撤销**（中）：轮导航 rail、轮尾文件卡 + 预检撤销。
17. **错误可见性 / 错误边界**（已对齐）：`SessionErrorBanner` + 指纹抑制 +
    `AppErrorBoundary`/`ScopedErrorBoundary`。
18. **侧边面板多标签页**（已对齐）：`lib/sidePaneTabs.ts` + `useSidePaneTabs`。
19. **任务行行内归档**（已对齐）：两击确认、运行中禁用。
20. **工具入参与 diff 预览**（已对齐）：`PermissionToolPreview` + `lib/toolDiffPreview.ts`。
21. **技能（Skills）**（中）：发现/启停/清单公告/`Skill` 工具/设置页分区。
    无导入/删除/同步到 common、无 plugin scope。
22. **子代理 / Agent 工具**（中）：真实 child 会话、禁止嵌套、后台启动、完成通知、
    审批代理、三处配置路径、内置项模型覆盖、设置页分区、瓦片脸、来源徽标、
    `subagent` 行、运行态投影（含启动回填 `hydrateSubagentProjection`）。
    偏离：无 SendMessage 续接、无无进展提醒、无崩溃对账、无 session-input 账本。
23. **推理档位自动补全的数据源**（中）：ZCode 用内置 Rules（models.dev 源已退役）；
    Vela 经用户授权用 models.dev（24h 缓存 + 单级 + 降级），只填未修改字段。

> 2026-12-12 治理审计新增登记（24–33）。背景：全链路子系统覆盖审计发现以下子系统在
> Vela **连协议频道都没有或只有恒空 stub**，模型后续开发极易在 UI/services 内自创
> 等效替代（自造安装器、自造 hook 分发、自造通知中心）。本批先固化边界，动手实现时
> 必须按 AGENTS.md「ZCode 对齐决策协议」四层补链路：shared 频道+schema →
> services contract+实现+Host 注册 → client 代理 → UI 消费。

24. **更新 / 自动升级 / 通知中心**（高，未实现）：ZCode 有 `autoUpdater`、
    `forceUpdatePrompt`、global-notice 与通知声音体系。Vela 无 updater 模块、无
    Update 频道。**禁止**在 UI 里自造「新版本提示」假通知；一期不做自动更新。
25. **插件市场 / 插件管理 / 插件 UI / 扩展宿主**（高，stub）：`IPluginsService.getOverview`
    恒返回空目录 + `capability.supported=false`，侧栏弹窗只渲染「未接入」空态。
    **禁止**自造插件安装/启用逻辑冒充已接入；实现时按 ZCode
    `pluginManagementService` + `extension-host` 契约补四层。
26. **Hooks 子系统**（高，未实现）：workspace hook 配置、事件分发、会话内 hook 提示
    （ZCode `hooksService` / `WorkspaceHookPendingBanner`）。注意偏离 #5 的「hooks」
    指压缩时机，与本系统无关。**禁止**在 agent-core 内自创 hook 分发替代。
27. **工作流（dynamic-workflow）**（高，二期）：Vela `components/workflow/` 只是 Agent
    面部动效表现层，**不是工作流子系统**，不要误判为已对齐。ZCode 本体在
    `apps/zcode-cli/packages/dynamic-workflow` + `project-workflow`。一期不做，禁止
    在该目录塞工作流逻辑；Slash 目录亦不含伪造的 `workflow` 命令。
28. **工具渲染器注册表**（中，部分）：ZCode 有 `ToolCallBlocks/renderers/` 注册表
    （60+ 专用渲染器）；Vela 为 `ConversationRows` 扁平分支。新增工具行禁止继续在
    分发器里堆 if/else，应先核对 ZCode 是否有对应 renderer 再决定补注册表或登记。
29. **项目记忆 Memory**（中，未实现）：ZCode 有 `memoryService` 项目记忆读写。
    Vela 无 memory 服务；`/init` 展开在 `slash-commands.ts`，是当前唯一生成
    AGENTS.md 的入口，不要另造记忆写入路径。
30. **运行中计时数据源**（中，审计 A1，已于 2026-12-12 修复）：Host 在
    `control.runningStartedAt` 结构化下发（与 turnHeader 同源落账），Composer 直读，
    行扫描已删除；冷快照截掉 turnHeader 时计时不再消失。
31. **首选模型持久化**（中，审计 A2，已于 2026-12-12 修复）：Host `settings` KV 持久化
    （`ProviderService.get/setPreferredModel`，写入前 Host schema 校验），UI 经 store
    `preferredModel` 消费；`lib/providerSelection.ts` 的 localStorage 自持已删除。
32. **附件 staging 状态所有权**（低，审计 A4，已于 2026-12-12 修复）：状态收口到
    `store/composerAttachmentsStore` 按 `scopeKey` 分桶，hook 只做采集与上传编排；
    切会话自动换桶，手写 `clearAll()` 已删除（发送成功走 `clearSent` 显式清理）。
34. **子代理已结束目录与后台进度段**（中，审计新增）：ZCode 有
    `SubagentDirectorySidePane`（运行中 + 已结束分组、分页 cursor）与工具行内的
    `BackgroundAgentProcessSection`（启动状态/后台同步输出/outputFile）。
    Vela ended 投影只有内存尾部窗口（32 条）、工具行启动即置 success 无后台段。
    注册为二期；禁止在胶囊里堆成功日志冒充目录。
35. **工具进度 fraction**（低，审计 B1 登记）：ZCode `ToolProgress.fraction`
    驱动 determinate 进度条；Vela 协议无此字段，工具行恒走 indeterminate
    扫光（本批已补）。接线需协议→投影→UI 三层，登记待办。

36. **任务标题走马灯**（低，截图审计登记，已于 2026-12-13 整移植）：
    ZCode `TaskTitleOverflowText`（标题溢出且行 hover 满 1s 后以 Web
    Animation 滚动副本呈现全文，双侧 mask 随位移切换）已按语义移植进
    `SidebarTaskRow` 的 `TaskTitle`；保留项仅整行原生 `title` 提示与
    ZCode 一致（组件内层不挂原生 title，避免遮挡滚动副本）。

33. **数据同步 / 对话分享 / OAuth 登录 / 语音输入 / 浏览器操作(CUA) / 远程连接 /
    生成式UI**（低，二期不做）：ZCode 均有对应子系统（data-sync、
    conversation-share、oauth、voice-input、cua-permission-broker、
    remote-sync、gen-ui）。Vela 定位本地单机工作台，一期不实现；禁止私造导出/
    分享按钮或登录入口冒充。

## 结构性陷阱登记

- **`packages/ui/src/v4/` 是空目录**：ZCode 同路径有 170+ 文件，Vela 采用扁平
  `components/` + `lib/` + `store/` 结构。禁止照 ZCode 文档往 `v4/` 下写代码长出
  第二套并行架构；移植 ZCode v4 文件时按 Vela 分层落位（组件进 `components/`、
  纯逻辑进 `lib/`、状态进 `store/`），并在文件头注明来源。

## 膨胀基线（2026-12-12 实测）

全仓 399 源文件 / 68,901 行（`.ts/.tsx`，排除 test/dist/out/*.d.ts），其中
ui 211 文件 37,903 行（55%）、services 95 文件 16,292 行（23.6%），二者占 78.6%。

450–599 行高危文件（下一批功能禁止继续往里塞，动手前先评估拆分）：
`services/src/session-repository.ts`（599）、`agent-core/src/loop.ts`（597）、
`ui/src/components/Workbench.tsx`（595）、`ui/src/components/ProjectSidebar.tsx`（588）、
`services/src/mcp-adapter.ts`（588）、`ui/src/components/CommandCenterDialog.tsx`（579）、
`services/src/skills/service.ts`（573）、`ui/src/store/workbench.ts`（567）、
`ui/src/components/PreviewPane.tsx`（562）、`ui/src/components/settings/McpSettingsSection.tsx`（560）、
`services/src/host.ts`（557，`createHost` 单函数约 357 行）、
`ui/src/components/Composer.tsx`（554）、`services/src/subagent/service.ts`（554）、
`ui/src/components/ConversationRows.tsx`（546）、`ui/src/components/ConversationContentRows.tsx`（542）、
`services/src/filesystem-service.ts`（537）、`ui/src/components/ComposerAssist.tsx`（525）、
`ui/src/components/ConversationFileSummary.tsx`（514）、
`shared/src/domain/event.ts`（511）、`ui/src/components/settings/SubagentsAgentForm.tsx`（505）；
另有 `ConversationTimeline.tsx`（468）、`WorkspaceFileTree.tsx`（465）等在 450+ 区。

已有例外豁免（`architecture-policy.yaml`，到期 2026-12-31）：`provider/retry.ts`(852)、
`services/session-runtime.ts`(1213)、`ui/src/components/DiagramPreviewDialog.tsx`(684)。
到期必须三选一：续期写明理由 / 按关注点拆分 / 删除例外。

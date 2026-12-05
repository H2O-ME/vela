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
    Vela 经用户授权用 models.dev（24h 缓存 + 单飞 + 降级），只填未修改字段。

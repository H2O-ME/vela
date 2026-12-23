# Vela 开发约定

Vela 是本地桌面 Agent 工作台。用户选定项目目录、配置模型并发起会话，可以在同一工作台审批工具调用、查看文件变更、使用终端，以及管理 MCP、技能和子智能体。产品验收从用户实际操作的入口开始。[正式仓库](https://github.com/H2O-ME/vela)

## 与项目负责人协作

1. **先理解需求。** 用用户能观察到的结果描述目标。例如「刷新窗口后，仍能看到刚派出的子智能体」。从界面或服务入口追到状态写入和读取的位置，读当前实现、相关调用者和已有用例。遇到文档、提交说明与代码互相矛盾时，把分歧列清楚。
2. **约定范围。** 通常先在计划模式讨论，写清要改的行为、影响的模块、完成条件和有区分度的验证，等负责人确认后实施。负责人明确要求一次完成时直接实施。可逆的实现细节由开发者决定。涉及访问范围、旧数据兼容或明显不同的用户体验时，说明选择及后果。
3. **沿真实链路实现。** 优先复用现有接口与状态所有者。改一个字段时，同时查生成、传输、持久化、重新加载和界面消费。改异步操作时，沿取消、重复触发与失败收尾各读一遍相关分支。提交前用 `git diff` 核对实际变更与任务的对应关系。
4. **按风险验证。** 选一个会在错误实现上失败的动作或断言，说明它覆盖哪条链路。现有用例能说明问题时直接复用。只有缺少对具体回归的保护时才增加用例。跨包修改补类型检查，涉及进程入口、原生依赖或资源打包时再构建桌面应用。全量测试适用于影响面广或准备发版的任务。
5. **逐项结案。** 每次明确写出「计划完成情况」「验证结果」「未完成或未验证」。写明实际运行过的命令或观察到的操作、失败项及其影响，以及自行作出的产品判断。部分完成时列剩余操作和阻塞原因。仅凭静态分析得出的结论要标明来源。

## 本地开发

从仓库根目录运行。根清单要求 Node.js ≥ 22.12.0，开发可使用 Node 24。包管理器锁定为 pnpm 10.33.0。若系统的 `pnpm --version` 不一致且已安装 Corepack，可把下列命令开头的 `pnpm` 换成 `corepack pnpm`。[根清单](package.json) · [桌面清单](apps/desktop/package.json)

| 要做的事 | 命令 | 观察点 |
| --- | --- | --- |
| 初始化 | `pnpm install --frozen-lockfile` | 使用仓库锁定的依赖。首次运行 Electron 需要下载匹配平台的二进制，可预先执行 `pnpm --filter @vela/desktop exec install-electron` |
| 开发桌面端 | `pnpm dev` | Electron 打开工作台，窗口收到 Host 端口后才挂载业务界面 |
| 配置真实对话 | 在工作台点「配置模型」，或打开设置中的「连接云端模型」，验证并选用模型，再打开项目 | 确认当前对话实际使用的模型。验收记录中分别写出受控请求与真实供应商请求的结果 |
| 核对跨包契约 | `pnpm typecheck` | 编译项目引用，核对入口、类型和调用者 |
| 检查依赖边界 | `pnpm architecture:check`；修改策略或检查器时加跑 `pnpm test:architecture` | 核对新增 import、包 exports、分层和跨包环 |
| 验证一次会话 | `pnpm --filter @vela/services exec tsx --test --test-name-pattern="text turn: turnHeader" test/session-runtime.test.ts` | 现有用例用受控 Provider 和临时库核对轮次、消息及状态，适用于会话编排修改 |
| 桌面构建 | `pnpm build` | `apps/desktop/out` 中应有 main、独立 Host、preload 和 renderer 入口 |
| 本机打包 | `pnpm package` | 生成当前平台的未封装目录。安装程序使用 `pnpm --filter @vela/desktop dist`，发布前验证对应平台产物 |

## 修改前从哪里读

| 任务 | 入口与状态所有者 |
| --- | --- |
| 启动、白屏、重载 | [Electron 主进程](apps/desktop/src/main/index.ts) 建窗口，[Host 进程管理](apps/desktop/src/main/host-process.ts) 建通道，[preload](apps/desktop/src/preload/index.ts) 交付端口，[renderer](apps/desktop/src/renderer/src/main.tsx) 挂载 React。窗口重载与 Host 重启分别验证。 |
| 新增跨进程能力 | [shared](packages/shared/src/index.ts) 定义数据契约，[rpc](packages/rpc/src/index.ts) 实现传输，[services](packages/services/src/index.ts) 导出浏览器可用契约，[Host](packages/services/src/host.ts) 注册服务和校验，[client](packages/client/src/serviceAccess.ts) 提供调用代理。Node 实现走 [services/node](packages/services/src/node.ts)。 |
| 对话、停止、工具审批 | 从 UI 的 [发送动作](packages/ui/src/store/sendActions.ts) 追到 [AgentService](packages/services/src/agent/agent.ts)、[SessionRuntime](packages/services/src/session-runtime.ts)、[runTurn](packages/agent-core/src/loop.ts) 与 [工具分发](packages/agent-core/src/execute-tool.ts)。[Provider](packages/provider/src/providers.ts) 翻译模型流，工具执行和权限裁决在运行时。 |
| 事件与恢复 | [帧发布](packages/services/src/session-frame-publisher.ts) 把持久行或内存状态送往订阅者；[快照](packages/services/src/session-snapshot.ts) 负责首次订阅与重连，[UI 数据层](packages/ui/src/store/sessionDataLayer.ts) 应用快照、消费增量和分页。新字段需沿两条传输路径核对。 |
| 旧数据与本地配置 | [迁移](packages/db/src/migrations.ts)、[迁移执行器](packages/db/src/runner.ts)、[会话仓储](packages/services/src/session-repository.ts)、[磁盘路径](packages/services/src/app-paths.ts)。核对实际 SQL、旧行默认值、启动修复；数据改动用临时库。测试用户级子智能体配置时给 Host 同时传临时 `userDataDir` 和 `homeDirectory`。 |

## 源码中沿用的约定

- **权限。** 对常规工具调用，`build` 交给审批流程，`guarded` 自动准许写入、命令执行仍走审批，`yolo` 自动准许。内置文件工具跨项目读取跟随同一模式轴：`build` 由 Host 生成一次性只读授权，`guarded`/`yolo` 自动放行。沿申请、单次或会话同意、拒绝、取消、撤销及重新订阅核查实际目标路径。手动附件使用用户提交的副本。[审批策略](packages/agent-core/src/permission.ts) · [路径策略](packages/agent-core/src/tools/path.ts)
- **迁移。** 已应用迁移的指纹由 SQL 内容生成。发布后的结构调整、修正与数据回填都追加新迁移，保留旧 SQL 以兼容现有数据库。[迁移执行器](packages/db/src/runner.ts)
- **日志。** 服务使用有作用域的 `createServiceLogger`。逐帧细节用开发态 debug，生命周期用 info，可恢复异常用 warn，导致操作中断的故障用 error。凭证留在 Host 的专用读取路径。传递环境给子进程时核对现有允许列表。[日志实现](packages/services/src/service-logger.ts) · [子进程环境](packages/shared/src/process-env.ts)

## 参考 ZCode 的方法

对齐某项体验时，记录 ZCode 的具体源码位置和用户动作，再检查 Vela 是否具备相同的状态、权限与数据来源。例如对齐「重开窗口后恢复会话」时，逐项看谁持有任务、谁重建投影、谁释放旧连接。验收使用 Vela 的桌面入口。两边的包名、启动命令和协议版本各自以本仓库为准。[ZCode 工程约定](https://github.com/zai-org/ZCode/blob/main/AGENTS.md) · [连接实现](https://github.com/zai-org/ZCode/blob/main/packages/client/src/messageport.ts) · [会话协议](https://github.com/zai-org/ZCode/blob/main/packages/shared/src/zcode-protocol-v4/snapshot.ts)

## ZCode 对齐决策协议（动代码前）

最高原则：**Vela 的架构、目录、协议、命名、校验方式一律对齐 `D:/web/zcode-ui-reference`。** 模型开发新功能最大的风险不是写错代码，而是在 Vela 里找一个「能跑的等效替代」绕过 ZCode 的真实分层——例如在 UI 组件里硬编码本该走 Host 服务的目录、用前端 `useState`/localStorage 冒充 Host 状态所有者、从渲染行倒推本该结构化下发的运行时事实、用正则猜后端已结构化的数据。动任何状态/跨层改动前，先回答这 8 个问题（对齐 ZCode `.agents/skills/architecture-governance` 的决策协议）：

| 问题 | 要答什么 |
| --- | --- |
| 行为 | 哪个 ZCode 文件定义了这个行为？用户动作与验收用例是什么？先在 `D:/web/zcode-ui-reference` 找到同名概念的真实实现，再看 Vela 的对应链路缺哪一层 |
| 所有者 | 哪一个模块/服务拥有这份可变状态并接受写入？其他层只读它的契约、发命令，不另存第二份队列/缓存/派生真相 |
| 契约 | 最小的 typed 读/写/事件契约是什么、谁允许调用？新增跨进程能力必须四层同时落：shared 频道+schema → services contract+实现+Host 注册 → client 代理 → UI 消费 |
| 层 | 新文件属于哪一层（contract < domain < app < adapters < ui）？导入只能向低层走公开入口；需要 `await` 就不是 domain，知道自己是 sqlite/MessagePort/timer 就是 adapters |
| 复用 | 现有哪条命令/服务/hook/适配器已经表达了这件事？新路径必须先说明为什么不能复用已有路径 |
| 时间 | 事件顺序、幂等键、stale-result 规则、重试边界、replay/resume 边界写清在动手前 |
| 投递 | 桌面 continuous 直播与可恢复 replay 语义是否分别保住？快照与增量两条传输路径都要核 |
| 上下文 | 哪些契约/spec/测试足以支撑实现而不通读整模块？证据不足时扩大阅读面，而不是猜 |

有状态或跨边界的改动，动手前在计划或提交说明里写下：所有者、命令路径、派生视图来源、顺序/幂等、契约与测试集合。

出现「Vela 没有 ZCode 有的架构」时，结论不是在 Vela 里找替代品，而是按 ZCode 分层补齐链路；若一期明确不做，在 [docs/zcode-deviations.md](docs/zcode-deviations.md) 登记偏离并写清边界（禁止自创的范围），登记前禁止在 UI 里先做局部交互冒充已实现。

## 反模式（设计阶段拒绝）

- 渲染进程/UI 组件写持久化、运行时状态或第二套队列（偏好类状态必须经 shared 契约落 Host 服务，见偏离清单登记项）；
- 两个服务接受同一命令、或两处都声称拥有同一状态字段；
- 新建 cache、event-bus、轮询、定时器调度去重复已有路径（时间/草稿/滚动记忆已有 `secondClock`/`composerDrafts`/`chatSessionScrollMemory` 等共享机制，先查再造）；
- domain 对象直接 import 文件系统/进程/网络/timer/平台 API；
- 跨模块深导入只是为了躲开定义契约（跨模块只能走 policy 的 `publicEntrypoints`）；
- 从展示数据倒推运行时事实（渲染行、文本内容），而 Host 协议已有结构化字段时必须消费结构化字段；
- 拼字符串/猜分隔符/正则解析去代替已有的结构化工具与协议解析；
- 没有显式迁移边界就跨多个模块做大范围重构。

## 扩容护栏

- 单文件 600 行上限由 `architecture:check` 机械执行；450 行以上文件动手前先评估按关注点拆分，禁止「再塞一把」顶格（当前 450–599 行高危清单见偏离清单末尾的膨胀基线）；
- 例外（`architecture-policy.yaml` 的 `exceptions`）必须有 `reason` 与到期日，到期三选一：续期写明理由、按关注点拆分、或删除；
- 类公共方法超过 24 个即拆类或引入 facade；单函数体超过约 150 行应拆为按关注点命名的私有方法或独立模块；
- 新增源文件必须落在 policy 已声明 `roots`/`layers` 的目录内；需要新目录时先在 policy 登记模块与层，再写代码（检查器对未声明层文件报 `undeclared-layer-file`）；
- UI 层禁止直连 service 实现（`@vela/services/node`、相对路径进 services 实现文件），只能经契约与 client 代理（检查器规则 `ui-implementation-import`）；
- 已知未机械执行的 policy 声明（`maxPublicMethods`）动手修改 policy 时必须同步检查器实现或删除声明，禁止长期保留纸面规则误导评审。

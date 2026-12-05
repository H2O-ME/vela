# Vela 开发约定

Vela 是本地桌面 Agent 工作台。用户选定项目目录、配置模型并发起会话，可以在同一工作台审批工具调用、查看文件变更、使用终端，以及管理 MCP、技能和子智能体。产品验收从用户实际操作的入口开始。[正式仓库](https://github.com/H2O-ME/vela)

## 与项目负责人协作

每轮新开发先从正式仓库 `H2O-ME/vela` 拉取最新的 `main`，再从刚拉取的提交创建独立任务分支。本地将正式仓库命名为 `origin` 时，依次运行 `git fetch origin main` 和 `git switch --no-track -c <任务分支> origin/main`。保留其他任务尚未提交的改动，必要时使用独立工作树。

完成改动并按风险验证后，将任务分支推送到有写权限的仓库，通过 PR 提交到正式仓库的 `main`。使用个人 fork 时，从 fork 的任务分支发起跨仓库 PR。同一任务的审阅修改继续推送到原 PR 分支。结案时附上 PR 链接，并说明实际验证结果和待验证项。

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

- **权限。** 对常规工具调用，`build` 交给审批流程，`guarded` 自动准许写入、命令执行仍走审批，`yolo` 自动准许。内置文件工具跨项目读取在三种模式下均由 Host 单独裁决。沿申请、单次或会话同意、拒绝、取消、撤销及重新订阅核查实际目标路径。手动附件使用用户提交的副本。[审批策略](packages/agent-core/src/permission.ts) · [路径策略](packages/agent-core/src/tools/path.ts)
- **迁移。** 已应用迁移的指纹由 SQL 内容生成。发布后的结构调整、修正与数据回填都追加新迁移，保留旧 SQL 以兼容现有数据库。[迁移执行器](packages/db/src/runner.ts)
- **日志。** 服务使用有作用域的 `createServiceLogger`。逐帧细节用开发态 debug，生命周期用 info，可恢复异常用 warn，导致操作中断的故障用 error。凭证留在 Host 的专用读取路径。传递环境给子进程时核对现有允许列表。[日志实现](packages/services/src/service-logger.ts) · [子进程环境](packages/shared/src/process-env.ts)

## 参考 ZCode 的方法

对齐某项体验时，记录 ZCode 的具体源码位置和用户动作，再检查 Vela 是否具备相同的状态、权限与数据来源。例如对齐「重开窗口后恢复会话」时，逐项看谁持有任务、谁重建投影、谁释放旧连接。验收使用 Vela 的桌面入口。两边的包名、启动命令和协议版本各自以本仓库为准。[ZCode 工程约定](https://github.com/zai-org/ZCode/blob/main/AGENTS.md) · [连接实现](https://github.com/zai-org/ZCode/blob/main/packages/client/src/messageport.ts) · [会话协议](https://github.com/zai-org/ZCode/blob/main/packages/shared/src/zcode-protocol-v4/snapshot.ts)

<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Vela：本地桌面 Agent 工作台。左侧是名称与说明，右侧是同一窗口里的会话、工具审批卡和终端。">
</p>

<p align="center">
  <a href="https://github.com/H2O-ME/vela/releases/latest"><img src="https://img.shields.io/github/v/release/H2O-ME/vela?label=%E4%B8%8B%E8%BD%BD&color=1C84FC" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20x64-1C84FC" alt="平台：Windows x64">
  <img src="https://img.shields.io/badge/Electron-45-2B2E33" alt="Electron 45">
  <img src="https://img.shields.io/badge/React-19-2B2E33" alt="React 19">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-2B2E33" alt="Apache-2.0"></a>
</p>

**Vela 是一个 Windows 桌面 Agent 工作台。** 你选定一个项目文件夹、接入自己的云端模型，就在同一个窗口里对话、审批文件改动、回滚、看终端。它不做云端托管：会话、检查点和凭据都留在本机。

它对齐 [ZCode](https://github.com/zai-org/ZCode) 的产品形态与工程约定。本仓库的 [AGENTS.md](./AGENTS.md) 记录对齐纪律，[docs/zcode-deviations.md](./docs/zcode-deviations.md) 记录还剩哪些差距。

---

## 一个窗口里发生什么

<img src="./assets/readme/workflow.svg" width="100%" alt="一次会话的四个阶段：发起、模型请求工具、本地裁决与执行、结果回到对话。">

Agent 需要读项目外的文件、写文件或执行命令时，Vela 不默认放行：请求先落到审批卡，由你按「允许一次 / 本会话允许 / 拒绝」决定。终端和获准执行的命令使用当前 Windows 用户的权限。

- **三档权限模式**：`build` 每次审批，`guarded` 自动准许写入但命令仍需审批，`yolo` 全放行（进入前必须确认免责声明）。
- **待审批集中入口**：侧栏「待审批」列出各项目正在等你的任务；切到别的应用时发一次 Windows 通知，点通知回到原来那张卡。
- **轮尾文件卡**：一轮结束后列出改动的文件，可预检并撤销到该轮之前；进程在撤销途中被杀，下次启动继续未完成的恢复。

## 装起来用

1. 到 [Releases](https://github.com/H2O-ME/vela/releases/latest) 下载 `Vela Setup <版本>.exe`，选择安装位置。安装包内含桌面应用、后台服务和终端组件。
2. 启动后点工作台的「配置模型」，选 OpenAI、Anthropic 或自定义云端服务，填入供应商签发的 API Key 与模型 ID；自定义服务还要填 HTTPS 接口地址并选 API 格式。
3. 点「验证并使用」。Vela 会向该模型发一条简短文本请求，**供应商可能计费**。
4. 打开项目文件夹，例如发送「阅读这个项目的 README，用三句话介绍它」。

模型可随时在设置里重配。需要 Git 功能时，系统中应有可用的 Git。

<details>
<summary>卸载、数据位置与凭据约束</summary>

- 会话数据库、文件检查点和加密后的凭据放在 Electron 的 `userData` 目录下；卸载安装包不会自动清空。
- `设置 → 常规` 里可关闭审批通知，也可切换主题与界面字号。
- 接口地址变更后必须重新输入 API Key。凭据与地址绑定，换地址不复用旧密钥。

</details>

## 从源码跑

需要 Node.js ≥ 22.12 与 pnpm 10.33.0。

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 会拉起 Electron，窗口在手握 Host 端口后才挂载业务界面。首次运行需要下载匹配平台的 Electron 二进制，可先执行 `pnpm --filter @vela/desktop exec install-electron`。

| 要做的事 | 命令 |
| --- | --- |
| 跨包类型检查 | `pnpm typecheck` |
| 依赖边界与分层检查 | `pnpm architecture:check` |
| 全量测试 | `pnpm test` |
| 构建桌面端 | `pnpm build` |
| 打 Windows 安装包 | `pnpm --filter @vela/desktop dist` |

安装程序生成在 `apps/desktop/release/`。

## 进程怎么分工

<img src="./assets/readme/architecture.svg" width="100%" alt="四层架构：Renderer 经 preload 与主进程通信，主进程用 utilityProcess 启动 Host；Renderer 与 Host 之间用 MessagePort 直连 RPC；Host 内是 agent-core、provider、db 与 mcp/pty/git。">

- **Renderer** 只做界面与状态（React 19 + Zustand + Tailwind）。`contextIsolation` 开启、`nodeIntegration` 关闭，不可配置。
- **preload** 用 `contextBridge` 交付端口，把 IPC 转成主世界可用的 `MessagePort`。
- **主进程** 管窗口、单实例、通知与窗口状态，并用 `utilityProcess.fork` 启动 Host。
- **Host** 是独立进程，承载全部服务：轮次编排、工具分发、权限裁决、模型调用、SQLite 持久化、MCP、PTY 与 Git。业务数据走 Renderer ↔ Host 的直连 RPC，不经过主进程。

| 包 | 职责 |
| --- | --- |
| `packages/shared` | 跨进程数据契约、频道名、子进程环境白名单 |
| `packages/rpc` | ChannelServer/Client、错误重建、取消、服务代理 |
| `packages/agent-core` | 轮次循环、工具实现、权限策略、上下文压缩 |
| `packages/provider` | OpenAI 兼容与 Anthropic 的流式翻译、重试与退避 |
| `packages/services` | 服务层：会话、项目、文件、MCP、技能、子代理、Git、终端 |
| `packages/db` | `node:sqlite` 驱动 + Drizzle，迁移与启动修复 |
| `packages/client` | 渲染侧的服务调用代理 |
| `packages/ui` | 组件、状态、i18n 与设计系统实现 |
| `apps/desktop` | Electron 主进程、preload、Host 入口与打包配置 |

## 内置能力

**工具**：`Read` `Write` `Edit` `Glob` `Grep` `Bash` `WebFetch` `TodoRead` `TodoWrite` `Skill` `Agent`。只读工具可并行（最多 4 个）；`Bash` 与写入必然经过权限裁决。

**会话**：流式输出、思考档位、轮导航、队列输入、`Esc` 停止、上下文自动压缩与 `/compact`、Markdown/表格/代码/Mermaid 渲染。

**扩展**：MCP（stdio / HTTP / SSE，配置、探活与重连）、技能（发现与启停）、子代理（真实子会话，禁止嵌套，可后台运行）。

**工作区**：文件树与只读预览、多标签终端、跨会话共享的侧面板、命令中心（`Ctrl/Cmd+K`）、整页设置与静态搜索。

## 安全边界

这几条是设计约束，不是可选项：

- **凭据**：API Key 用 AES-256-GCM 加密存盘，材料放在独立文件；密钥**永不经过 RPC**，列表接口只返回 `hasApiKey`。
- **子进程**：一律 `spawn(binary, args[])` 且 `shell: false`，环境变量用白名单，不继承完整 `process.env`。唯一的 shell 例外是 `Bash` 工具，它是用户逐次授权的行为。
- **网络**：`WebFetch` 只允许 http/https，发请求前校验 host，拒绝 localhost、环回、私有与保留地址。
- **路径**：写入夹在项目根内（含硬链接与符号链接复核）；读取项目外文件需要一次性授权，可撤销。
- **数据**：SQLite 查询一律参数绑定，不拼接 SQL。

## 发版

推送 `v*` 标签，GitHub Actions 就会构建 Windows x64 安装包并发布到 Releases：

```powershell
git tag v0.1.0
git push origin v0.1.0
```

工作流先跑 `pnpm typecheck` 与 `pnpm architecture:check`，再打包上传，使用仓库自带的 `GITHUB_TOKEN`，无需额外密钥。也可以在 Actions 页面手动触发并指定版本号。安装包目前未做代码签名。

## 参与开发

先读 [AGENTS.md](./AGENTS.md)：它写明「先读 ZCode 再写代码」、按风险验证、逐项结案的协作方式。动 UI 前读 [DESIGN.md](./DESIGN.md)——`text-ui-*` 字号标度是强制约束。想了解与 ZCode 还差什么，看 [docs/zcode-deviations.md](./docs/zcode-deviations.md)。

```powershell
pnpm typecheck && pnpm architecture:check
```

提交前这两项必须通过。

## 许可证

[Apache-2.0](./LICENSE)

<p align="center">
  <sub>README 视觉资产位于 <a href="./assets/readme"><code>assets/readme/</code></a>，按 <a href="https://github.com/oil-oil/beautify-github-readme">beautify-github-readme</a> 的 GitHub-safe SVG 规则制作。</sub>
</p>

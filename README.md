# Vela

Vela 是一个 Windows 桌面 Agent 工作台。打开项目文件夹，接入自己的云端模型，就可以在同一窗口对话、审批文件操作、查看修改和使用终端。

## Windows 首次使用

1. 在 [Vela 发布页](https://github.com/H2O-ME/vela/releases)选择一个已发布的版本，下载 Windows x64 的 `Vela Setup <版本>.exe`，打开后选择安装位置。安装包包含桌面应用、后台服务和终端组件。
2. 启动 Vela，点工作台上的「配置模型」。选择 OpenAI、Anthropic 或「自定义云端服务」。准备好供应商签发的 API Key 和有权访问的模型 ID。自定义服务还需填写 HTTPS 接口地址并选择 API 格式。
3. 点「验证并使用」。Vela 会向该模型发送一条简短文本请求，供应商可能计费。连接成功后打开项目文件夹。例如，选择一份自己的笔记项目，发送「阅读这个项目的 README，用三句话介绍它」。
4. Agent 需要读取项目外的文档时，在审批卡核对路径。可以仅允许这一次、在当前会话允许读取该文件或目录，或者拒绝。要撤销授权，在输入框的权限菜单打开「本会话的项目外只读权限」。也可以直接把某个文档作为附件发给模型。

模型可从设置里重新配置。内置文件工具的只读授权只覆盖所选范围。终端和获准执行的命令使用当前 Windows 用户的权限。需要 Git 功能时，系统中应有可用的 Git。

侧栏的「待审批」集中显示各项目正在等你的任务。点击任务进入原来的审批卡。切换到其他应用时，Vela 默认发一次 Windows 通知；可在「设置 → 常规」关闭通知。

## 从源码构建

需要 Node.js ≥ 22.12 和 pnpm 10.33.0。在仓库根目录运行：

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

制作 Windows x64 安装包：

```powershell
pnpm build
pnpm --filter @vela/desktop exec electron-builder --win nsis --x64 --publish never
```

安装程序生成在 `apps/desktop/release/`。开发流程、源码入口和验收要求见[开发约定](AGENTS.md)。

## 自动发版

推送 `v*` 标签（如 `v0.1.0`）即可由 GitHub Actions（`.github/workflows/release-windows.yml`）自动构建 Windows x64 安装包并发布到 Releases：

```powershell
git tag v0.1.0
git push origin v0.1.0
```

也可以在该工作流的 Actions 页面手动触发并指定版本号。版本号取自标签（手动触发时取输入值），安装包版本与标签保持一致；发布说明由提交记录自动生成。工作流会先运行 `pnpm typecheck` 和 `pnpm architecture:check`，再打包上传，使用仓库自带的 `GITHUB_TOKEN`，无需额外配置密钥。安装包目前未做代码签名。

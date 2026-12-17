import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 应用数据目录与本地 secret 材料。
 *
 * 目录布局（位于 Electron userData 下）：
 *   vela.db        会话 / 项目 / Provider 配置
 *   secret.key     加密 Provider 密钥的本地材料
 *   mcp.json       MCP 服务器配置（mcpServers 形状，可手工编辑）
 *   skills-state.json  技能的显式关闭记录（开启是默认值，不落盘）
 *   attachments/   composer 附件的文件本体（行里只存引用元数据）
 *   agents/        子代理输出（<parentSessionId>/<agentId>/metadata.json + output.txt）
 *
 * 子智能体的**用户 profile** 与输出目录不在这里：
 * - profile 照 ZCode `resolveUserSubagentRoot` 落在 `~/.zcode/agents`，
 *   与 ZCode 共用同一批自定义 agent（见 host.ts 的 userAgentsDir）；
 * - 启停状态照 ZCode `resolveSubagentStateFile` 落在 `~/.zcode/v2/agents-state.json`；
 * - 输出目录照 ZCode `resolveAgentOutputRootDir` 落在系统临时目录
 *   （`<tmpdir>/vela-agents`），是运行期产物，不该混进用户数据目录。
 *
 * 材料与密文分离存放是刻意设计：备份或同步数据库文件时不会连带泄漏密钥。
 * 它不是"用户密钥"，因此不做密码学派生，只要求足够熵。
 */

export interface AppPaths {
  userDataDir: string;
  databaseFile: string;
  secretFile: string;
  mcpFile: string;
  skillsStateFile: string;
  attachmentsDir: string;
  /** 子代理输出根（ZCode `outputRootDir`：系统临时目录）。 */
  agentsOutputDir: string;
  /**
   * 插件存储根 `<userData>/plugins`（形状对齐 ZCode 的 `~/.zcode/cli/plugins` 布局，
   * 但目录不共用）。兼容 ZCode 插件生态只在**格式层**：同一套文件名
   * （known_marketplaces.json / installed_plugins.json）、同一 JSON 形状、
   * 同一份 marketplace.json / plugin.json 规范与 source 路由——同一市场仓库
   * 在两边都能添加安装，互不写对方目录（用户拍板，不与 ZCode 共用存储根）。
   */
  pluginsDir: string;
  /** 插件启用态文件（enabledPlugins 形状同 ZCode，位置在 userData 下）。 */
  cliConfigFile: string;
}

export function resolveAppPaths(userDataDir: string): AppPaths {
  return {
    userDataDir,
    databaseFile: join(userDataDir, "vela.db"),
    secretFile: join(userDataDir, "secret.key"),
    mcpFile: join(userDataDir, "mcp.json"),
    // **已确认偏离**：ZCode 把技能启停写进 `~/.zcode/cli/config.json`（与 MCP、
    // 插件共享一份 CLI 配置）。Vela 没有 CLI 配置体系，单独一个文件；
    // 写入仍走 updateJsonObjectFile（写前重读 + 原子替换），
    // 文件不含别的字段也不会退化成"整份覆盖"。
    skillsStateFile: join(userDataDir, "skills-state.json"),
    attachmentsDir: join(userDataDir, "attachments"),
    // 照 ZCode `resolveAgentOutputRootDir`：输出是运行期产物，放系统临时目录。
    agentsOutputDir: join(tmpdir(), "vela-agents"),
    pluginsDir: join(userDataDir, "plugins"),
    cliConfigFile: join(userDataDir, "plugins", "config.json"),
  };
}

export function ensureUserDataDir(paths: AppPaths): void {
  if (!existsSync(paths.userDataDir)) {
    mkdirSync(paths.userDataDir, { recursive: true });
  }
}

export function readSecretFile(path: string): Buffer {
  const existing = readFileSync(path);
  if (existing.length < 32) throw new Error("secret-file.corrupted");
  return existing;
}

export function createSecretFile(path: string): Buffer {
  const material = randomBytes(32);
  writeFileSync(path, material, { flag: "wx", mode: 0o600, flush: true });
  return material;
}

export function loadOrCreateSecret(paths: AppPaths): Buffer {
  ensureUserDataDir(paths);
  try {
    return readSecretFile(paths.secretFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    return createSecretFile(paths.secretFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return readSecretFile(paths.secretFile);
  }
}

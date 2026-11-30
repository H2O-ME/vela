import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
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
 *   agents/        子代理输出（<parentSessionId>/<agentId>/metadata.json + output.txt，
 *                  ZCode agent outputRootDir 同职责）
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
  agentsDir: string;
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
    agentsDir: join(userDataDir, "agents"),
  };
}

export function ensureUserDataDir(paths: AppPaths): void {
  if (!existsSync(paths.userDataDir)) {
    mkdirSync(paths.userDataDir, { recursive: true });
  }
}

export function loadOrCreateSecret(paths: AppPaths): Buffer {
  ensureUserDataDir(paths);

  if (existsSync(paths.secretFile)) {
    const existing = readFileSync(paths.secretFile);
    // 材料过短说明文件被截断/损坏；继续用它会静默降低加密强度，必须显式失败。
    if (existing.length < 32) throw new Error("secret-file.corrupted");
    return existing;
  }

  const material = randomBytes(32);
  writeFileSync(paths.secretFile, material, { mode: 0o600 });
  try {
    // Windows 上 chmod 语义有限，但显式调用能收窄默认权限位，且不影响其他平台。
    chmodSync(paths.secretFile, 0o600);
  } catch {
    // 某些文件系统不支持权限位；材料本身仍在用户私有目录内。
  }
  return material;
}

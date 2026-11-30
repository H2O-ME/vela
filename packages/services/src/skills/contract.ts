import {
  ServiceChannels,
  type SkillsListResult,
  type SkillsPromptContext,
} from "@vela/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 技能服务契约。
 *
 * 方法集与签名照 ZCode `packages/services/src/skills/skills.ts:5-48`，
 * 但 Vela 只搬 3 个方法。逐条说明为什么：
 *
 * 搬：
 * - `list`：扫全作用域，返回技能 + 能力位 + 诊断；
 * - `setEnabled`：按 skillId 写启停；
 * - `buildPromptContext`：`$name` 命中正文注入。
 *
 * 不搬（`copyToCommon` / `removeFromCommon` / `deleteSkill`）：这三个都是
 * **文件系统写操作**，ZCode 为它们各写了一整套边界校验（realpath 父目录、
 * 受控根包含判定、软链只删链接）。Vela 首版把技能目录当作"用户自己的文件"，
 * 只读发现 + 启停，删除由用户在文件管理器完成。**这是有意的功能省略，
 * 不是漏做**：在没有 UI 会调它们之前先实现销毁路径，风险大于收益。
 *
 * `workspacePath` 在 ZCode 里 6 个方法都必填，Vela 三个方法同样必填：
 * 它能改变扫描结果（不同项目看到不同 workspace 技能）。
 *
 * 另外省略 ZCode 的 `workspaceIdentity` / `provider` 可选参数：Vela 只有一个
 * Agent provider 与一个数据库，两者都退化成常量；`setEnabled` 的 `scope`
 * 也省略——skillId 里已含 scope，服务端重新扫描后能自行判定，传入只会
 * 增加"与 id 不一致"的非法状态。
 */
export interface ISkillsService {
  /** 扫描 workspace / user 作用域的技能（含诊断与能力位）。 */
  list(input: { workspacePath: string }): Promise<SkillsListResult>;

  /**
   * 切换技能启停。
   *
   * `skillId` 来自 `list()`：`${scope}:${name}:${sha256(path) 前 12 位}`。
   * 服务端重新扫描解析 id → 当前路径（文件移动后 id 会变，找不到就抛
   * `Skill not found`，不静默丢弃）。
   *
   * 写盘语义照 ZCode：**开启是默认值、不落盘**（删掉该键即回到默认），
   * 只有显式关闭才写 `{ enable: false }`。这样新增技能、改技能路径都不需要
   * 迁移旧状态，删除技能也不会留下孤儿记录。
   *
   * 返回 `{ ok: true }` 而不是 `void`：Vela 在频道边界对结果也做 schema 校验，
   * `void` 会让 `okResult.parse(undefined)` 抛 `invalid_type`，表现为设置页一
   * 切换开关就报错。
   */
  setEnabled(input: {
    workspacePath: string;
    skillId: string;
    enabled: boolean;
  }): Promise<{ ok: true }>;

  /**
   * 把 prompt 里 `$skill-name` 命中的、当前启用的技能正文追加上去。
   *
   * 返回 `activatedSkillNames` 供调用方记录；未命中时原样返回 prompt。
   */
  buildPromptContext(input: {
    workspacePath: string;
    prompt: string;
  }): Promise<SkillsPromptContext>;
}

export const ISkillsService = createServiceDescriptor<ISkillsService>(
  ServiceChannels.Skills,
);

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSkillFrontmatter } from "../src/skills/frontmatter.js";
import {
  scanSkillFilesUnderRoot,
  walkSkillMarkdownPaths,
} from "../src/skills/discovery.js";
import { createSkillsService } from "../src/skills/service.js";
import { stripSkillFrontmatter } from "../src/skills/port.js";

/**
 * 技能发现链路的逐条对齐用例。
 *
 * 每个期望值都能在 ZCode 里找到对应行号（见各用例注释），
 * 不是"跑出来什么就断言什么"。
 */

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "vela-skills-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 在 dir 下写一份 SKILL.md（自动建父目录）。 */
async function writeSkill(
  root: string,
  relativeDir: string,
  body: string,
): Promise<string> {
  const directory = join(root, relativeDir);
  await mkdir(directory, { recursive: true });
  const path = join(directory, "SKILL.md");
  await writeFile(path, body, "utf8");
  return path;
}

// ---------------------------------------------------------------------------
// frontmatter（ZCode skillsService.ts:287-477）
// ---------------------------------------------------------------------------

test("frontmatter：解析 name / description，body 不含元数据段", () => {
  const parsed = readSkillFrontmatter(
    [
      "---",
      "name: deploy",
      "description: 部署流程",
      "---",
      "",
      "# 步骤",
      "1. 打包",
    ].join("\n"),
  );
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.name, "deploy");
  assert.equal(parsed.description, "部署流程");
  assert.equal(parsed.body, "# 步骤\n1. 打包");
  assert.deepEqual(parsed.keys, ["name", "description"]);
});

test("frontmatter：无 frontmatter 时整段都是 body", () => {
  const parsed = readSkillFrontmatter("# 只有正文\n内容");
  assert.equal(parsed.hasFrontmatter, false);
  assert.equal(parsed.name, "");
  assert.equal(parsed.body, "# 只有正文\n内容");
});

test("frontmatter：结束分隔行后必须是换行或 EOF（`--- foo` 不是结束）", () => {
  // 等价于 ZCode 正则的非贪婪语义：`--- foo` 后面不是换行，继续找下一个。
  const parsed = readSkillFrontmatter(
    [
      "---",
      "name: demo",
      "--- foo",
      "description: 后面的真结束",
      "---",
      "body",
    ].join("\n"),
  );
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.description, "后面的真结束");
  assert.equal(parsed.body, "body");
});

test("frontmatter：混进元数据段的 Markdown 标题搬回 body（leaked body）", () => {
  const parsed = readSkillFrontmatter(
    ["---", "name: demo", "# 误入的标题", "正文第一行", "---", "尾巴"].join(
      "\n",
    ),
  );
  assert.equal(parsed.name, "demo");
  assert.equal(parsed.body, "# 误入的标题\n正文第一行\n\n尾巴");
});

test("frontmatter：块标量 | 保留换行、> 折成空格，且只剥 1-2 个前导空格", () => {
  const literal = readSkillFrontmatter(
    [
      "---",
      "name: a",
      "description: |",
      "  第一行",
      "    缩进保留",
      "---",
    ].join("\n"),
  );
  assert.equal(literal.description, "第一行\n  缩进保留");

  const folded = readSkillFrontmatter(
    ["---", "name: a", "description: >", "  第一行", "  第二行", "---"].join(
      "\n",
    ),
  );
  assert.equal(folded.description, "第一行 第二行");
});

test("frontmatter：未加引号的中文描述含 `: ` 仍能被宽松读取", () => {
  const parsed = readSkillFrontmatter(
    ["---", "name: review", "description: 触发场景: 提交前检查", "---"].join(
      "\n",
    ),
  );
  assert.equal(parsed.description, "触发场景: 提交前检查");
});

test("frontmatter：引号剥离不校验成对（ZCode 同实现）", () => {
  const parsed = readSkillFrontmatter(
    ["---", `name: "deploy'`, "---"].join("\n"),
  );
  assert.equal(parsed.name, "deploy");
});

test("frontmatter：Windows 换行先归一", () => {
  const parsed = readSkillFrontmatter("---\r\nname: win\r\n---\r\nbody\r\n");
  assert.equal(parsed.name, "win");
  assert.equal(parsed.body, "body");
});

// ---------------------------------------------------------------------------
// 扫描器（ZCode skillDiscoveryWalk.ts / adapters scan.ts）
// ---------------------------------------------------------------------------

test("有界 DFS：支持分组目录，跳过 node_modules", async () => {
  await withTempDir(async (root) => {
    await writeSkill(root, ".", "---\nname: root-skill\n---\n");
    await writeSkill(root, "group/child", "---\nname: nested\n---\n");
    await writeSkill(root, "node_modules/pkg", "---\nname: ignored\n---\n");

    const found: string[] = [];
    for await (const path of walkSkillMarkdownPaths(root)) {
      found.push(path.slice(root.length + 1).replaceAll("\\", "/"));
    }
    assert.deepEqual(
      found.sort(),
      [
        ".zcode-does-not-exist".replace(".zcode-does-not-exist", "SKILL.md"),
        "group/child/SKILL.md",
      ].sort(),
    );
  });
});

test("有界 DFS：stopAtSkill 命中后不再进入子目录", async () => {
  await withTempDir(async (root) => {
    await writeSkill(root, ".", "---\nname: parent\n---\n");
    await writeSkill(root, "child", "---\nname: child\n---\n");
    const found: string[] = [];
    for await (const path of walkSkillMarkdownPaths(root, {
      stopAtSkill: true,
    })) {
      found.push(path);
    }
    assert.equal(found.length, 1);
  });
});

test("agent 扫描器：只认根与一层，不认二层", async () => {
  await withTempDir(async (root) => {
    await writeSkill(root, ".", "---\nname: root\n---\n");
    await writeSkill(root, "one", "---\nname: one\n---\n");
    await writeSkill(root, "one/two", "---\nname: two\n---\n");
    const found = await scanSkillFilesUnderRoot(root);
    const relative = found.map((path) =>
      path.slice(root.length + 1).replaceAll("\\", "/"),
    );
    assert.deepEqual(relative.sort(), ["SKILL.md", "one/SKILL.md"]);
  });
});

test("agent 扫描器：分类目录不算技能（拼出的路径不存在）", async () => {
  await withTempDir(async (root) => {
    await mkdir(join(root, "engineering"), { recursive: true });
    assert.deepEqual(await scanSkillFilesUnderRoot(root), []);
  });
});

test("agent 扫描器：根不存在返回空数组（ENOENT 是常态）", async () => {
  await withTempDir(async (root) => {
    assert.deepEqual(await scanSkillFilesUnderRoot(join(root, "missing")), []);
  });
});

// ---------------------------------------------------------------------------
// port：frontmatter 剥离（ZCode adapters/index.ts:325-333）
// ---------------------------------------------------------------------------

test("port 剥离：按行严格剥离，带 BOM 也能剥离", () => {
  assert.equal(stripSkillFrontmatter("\uFEFF---\nname: x\n---\n正文"), "正文");
  // 首行不是 `---` 时整段原样返回。
  assert.equal(
    stripSkillFrontmatter("前言\n---\nname: x\n---"),
    "前言\n---\nname: x\n---",
  );
});

// ---------------------------------------------------------------------------
// 服务：list / setEnabled / buildPromptContext
// ---------------------------------------------------------------------------

test("list：name 缺失用目录名兜底，排序 name→scope→path", async () => {
  await withTempDir(async (home) => {
    await withTempDir(async (workspace) => {
      // 无 frontmatter 的手写技能 → 目录名兜底。
      await writeSkill(workspace, ".zcode/skills/zeta", "# 无元数据");
      await writeSkill(
        workspace,
        ".zcode/skills/alpha",
        "---\nname: alpha\ndescription: A\n---\n正文",
      );

      const { service } = createSkillsService({
        homeDirectory: home,
        stateFilePath: join(home, "skills-state.json"),
      });
      const result = await service.list({ workspacePath: workspace });

      assert.deepEqual(
        result.skills.map((skill) => skill.name),
        ["alpha", "zeta"],
      );
      assert.equal(result.skills[0]?.description, "A");
      assert.equal(result.skills[1]?.description, "");
      assert.equal(result.capability.userScopeAvailable, true);
      // path 是 SKILL.md 文件而不是目录。
      assert.ok(
        result.skills.every((skill) => skill.path.endsWith("SKILL.md")),
      );
      assert.ok(result.skills.every((skill) => skill.sourcePath));
    });
  });
});

test("list：description 超 1024 字符跳过该技能并产诊断（不截断）", async () => {
  await withTempDir(async (home) => {
    await withTempDir(async (workspace) => {
      const longDescription = "x".repeat(1025);
      await writeSkill(
        workspace,
        ".zcode/skills/too-long",
        `---\nname: too-long\ndescription: ${longDescription}\n---\n`,
      );
      const { service } = createSkillsService({
        homeDirectory: home,
        stateFilePath: join(home, "skills-state.json"),
      });
      const result = await service.list({ workspacePath: workspace });
      assert.equal(result.skills.length, 0);
      assert.ok(
        result.diagnostics.some(
          (item) => item.code === "skill_description_too_long",
        ),
      );
    });
  });
});

test("project skill links stay within the worktree and user-installed links keep user scope", async (t) => {
  await withTempDir(async (dir) => {
    const home = join(dir, "home");
    const repo = join(dir, "repo");
    const workspace = join(repo, "app");
    const projectSkills = join(workspace, ".agents", "skills");
    const userSkills = join(home, ".agents", "skills");
    await mkdir(join(repo, ".git"), { recursive: true });
    await mkdir(projectSkills, { recursive: true });
    await mkdir(userSkills, { recursive: true });
    await writeSkill(repo, "docs/review", "---\nname: review\n---\nReview.");
    await writeSkill(dir, "personal", "---\nname: personal\n---\nPersonal.");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    try {
      await symlink(join(repo, "docs/review"), join(projectSkills, "review"), linkType);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      t.skip("The current environment does not permit directory links");
      return;
    }
    await symlink(join(dir, "personal"), join(projectSkills, "personal"), linkType);
    await symlink(join(dir, "personal"), join(userSkills, "personal"), linkType);
    const { service } = createSkillsService({ homeDirectory: home, stateFilePath: join(home, "state.json") });
    const { skills } = await service.list({ workspacePath: workspace });
    assert.deepEqual(skills.map(({ name, scope }) => [name, scope]), [
      ["personal", "user"], ["review", "workspace"],
    ]);
  });
});

test("setEnabled：开启是默认值不落盘，关闭写 enable:false", async () => {
  await withTempDir(async (home) => {
    await withTempDir(async (workspace) => {
      await writeSkill(
        workspace,
        ".zcode/skills/demo",
        "---\nname: demo\n---\n",
      );
      const stateFilePath = join(home, "skills-state.json");
      const { service } = createSkillsService({
        homeDirectory: home,
        stateFilePath,
      });

      const listed = await service.list({ workspacePath: workspace });
      const skillId = listed.skills[0]!.id;

      await service.setEnabled({
        workspacePath: workspace,
        skillId,
        enabled: false,
      });
      const raw = JSON.parse(await readFileUtf8(stateFilePath)) as {
        skills: Record<string, { enable: boolean }>;
      };
      const [configPath, value] = Object.entries(raw.skills)[0]!;
      assert.equal(value.enable, false);
      assert.ok(configPath.endsWith("SKILL.md"));
      assert.ok(!configPath.includes("\\"));

      const disabled = await service.list({ workspacePath: workspace });
      assert.equal(disabled.skills[0]?.enabled, false);

      // 再开启：删除 override，文件里不应留下 enable:true。
      await service.setEnabled({
        workspacePath: workspace,
        skillId,
        enabled: true,
      });
      const after = JSON.parse(await readFileUtf8(stateFilePath)) as {
        skills?: Record<string, unknown>;
      };
      assert.equal(after.skills, undefined);
      const enabled = await service.list({ workspacePath: workspace });
      assert.equal(enabled.skills[0]?.enabled, true);
    });
  });
});

test("setEnabled：找不到 skillId 抛 Skill not found", async () => {
  await withTempDir(async (home) => {
    await withTempDir(async (workspace) => {
      const { service } = createSkillsService({
        homeDirectory: home,
        stateFilePath: join(home, "skills-state.json"),
      });
      await assert.rejects(
        () =>
          service.setEnabled({
            workspacePath: workspace,
            skillId: "nope",
            enabled: false,
          }),
        /Skill not found: nope/,
      );
    });
  });
});

test("启停状态文件损坏时 list 按空配置展示，setEnabled 报错不写", async () => {
  await withTempDir(async (home) => {
    await withTempDir(async (workspace) => {
      const stateFilePath = join(home, "skills-state.json");
      await writeFile(stateFilePath, "{ this is not json", "utf8");
      await writeSkill(
        workspace,
        ".zcode/skills/demo",
        "---\nname: demo\n---\n",
      );

      const { service } = createSkillsService({
        homeDirectory: home,
        stateFilePath,
      });
      const listed = await service.list({ workspacePath: workspace });
      // 读失败 → 全部按默认启用展示，不影响浏览。
      assert.equal(listed.skills[0]?.enabled, true);

      // 写失败 → 抛错且**不覆盖**损坏文件（ZCode updateJsonObjectFile 同语义）。
      await assert.rejects(() =>
        service.setEnabled({
          workspacePath: workspace,
          skillId: listed.skills[0]!.id,
          enabled: false,
        }),
      );
      assert.equal(await readFileUtf8(stateFilePath), "{ this is not json");
    });
  });
});

test("buildPromptContext：$name 命中注入 <available_skills>，未命中原样返回", async () => {
  await withTempDir(async (home) => {
    await withTempDir(async (workspace) => {
      await writeSkill(
        workspace,
        ".zcode/skills/deploy",
        "---\nname: deploy\ndescription: 部署\n---\n步骤一",
      );
      const { service } = createSkillsService({
        homeDirectory: home,
        stateFilePath: join(home, "skills-state.json"),
      });

      const miss = await service.buildPromptContext({
        workspacePath: workspace,
        prompt: "没有引用",
      });
      assert.equal(miss.prompt, "没有引用");
      assert.deepEqual(miss.activatedSkillNames, []);

      const hit = await service.buildPromptContext({
        workspacePath: workspace,
        prompt: "请按 $deploy 执行",
      });
      assert.deepEqual(hit.activatedSkillNames, ["deploy"]);
      assert.match(hit.prompt, /^请按 \$deploy 执行\n\n<available_skills>/);
      assert.match(
        hit.prompt,
        /<activated_skill name="deploy" path="[^"]+SKILL\.md">/,
      );
      assert.match(hit.prompt, /步骤一/);
      assert.match(hit.prompt, /<\/available_skills>$/);
    });
  });
});

test("buildPromptContext：名字大小写敏感（$Deploy 不命中 deploy）", async () => {
  await withTempDir(async (home) => {
    await withTempDir(async (workspace) => {
      await writeSkill(
        workspace,
        ".zcode/skills/deploy",
        "---\nname: deploy\n---\n",
      );
      const { service } = createSkillsService({
        homeDirectory: home,
        stateFilePath: join(home, "skills-state.json"),
      });
      // 正则只认小写，`$Deploy` 连 mention 都收集不到。
      const result = await service.buildPromptContext({
        workspacePath: workspace,
        prompt: "$Deploy 一下",
      });
      assert.deepEqual(result.activatedSkillNames, []);
    });
  });
});

test("buildPromptContext：被停用的技能即使被提及也不注入", async () => {
  await withTempDir(async (home) => {
    await withTempDir(async (workspace) => {
      await writeSkill(
        workspace,
        ".zcode/skills/deploy",
        "---\nname: deploy\n---\n正文",
      );
      const { service } = createSkillsService({
        homeDirectory: home,
        stateFilePath: join(home, "skills-state.json"),
      });
      const listed = await service.list({ workspacePath: workspace });
      await service.setEnabled({
        workspacePath: workspace,
        skillId: listed.skills[0]!.id,
        enabled: false,
      });
      const result = await service.buildPromptContext({
        workspacePath: workspace,
        prompt: "$deploy 执行",
      });
      assert.deepEqual(result.activatedSkillNames, []);
      assert.equal(result.prompt, "$deploy 执行");
    });
  });
});

async function readFileUtf8(path: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  return readFile(path, "utf8");
}

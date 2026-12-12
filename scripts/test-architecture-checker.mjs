#!/usr/bin/env node
/**
 * 架构检查器的自测。
 *
 * 为什么需要它：一个永远输出 "OK" 的检查器看起来和"项目很干净"完全一样。
 * 这里用**临时创建的夹具模块**（不动真实源码）验证每条规则确实会报错。
 *
 * 夹具放在系统临时目录下，通过改写 policy 的 roots 指过去，
 * 因此不会污染仓库，也不会被 Mimosa 的源码扫描误拦。
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const repoRoot = process.cwd();
const failures = [];

function runChecker(policyText) {
  const fixture = mkdtempSync(join(tmpdir(), "vela-arch-"));
  try {
    // 夹具目录结构：一个 managed 模块 alpha，一个 beta
    mkdirSync(join(fixture, "packages/alpha/src"), { recursive: true });
    mkdirSync(join(fixture, "packages/beta/src"), { recursive: true });

    writeFileSync(join(fixture, "packages/alpha/src/index.ts"), "export const alpha = 1;\n");
    writeFileSync(join(fixture, "packages/alpha/src/deep.ts"), "export const deep = 2;\n");
    writeFileSync(
      join(fixture, "packages/alpha/src/importer.ts"),
      // 既深导入 beta，又没有声明 requires alpha->beta
      'import { beta } from "../../beta/src/deep.js";\nvoid beta;\n',
    );
    // 故意超过 maxFileLines: 5，用于验证行数规则确实生效。
    writeFileSync(
      join(fixture, "packages/alpha/src/long.ts"),
      "export const a1 = 1;\nexport const a2 = 2;\nexport const a3 = 3;\n" +
        "export const a4 = 4;\nexport const a5 = 5;\nexport const a6 = 6;\n" +
        "export const a7 = 7;\n",
    );
    writeFileSync(join(fixture, "packages/beta/src/index.ts"), "export const beta = 1;\n");
    writeFileSync(join(fixture, "packages/beta/src/deep.ts"), "export const betaDeep = 2;\n");
    writeFileSync(join(fixture, "packages/beta/src/consumer.ts"), 'import "@vela/alpha/deep";\n');

    // 两个新规则的违规样本：
    // - newdir/ 是 alpha 里未登记进 layers 的目录 → undeclared-layer-file
    // - ui 层文件直连 service 实现（相对路径进 beta/src）→ ui-implementation-import
    mkdirSync(join(fixture, "packages/alpha/src/newdir"), { recursive: true });
    writeFileSync(join(fixture, "packages/alpha/src/newdir/rogue.ts"), "export const rogue = 1;\n");
    mkdirSync(join(fixture, "packages/ui/src"), { recursive: true });
    writeFileSync(
      join(fixture, "packages/ui/src/bad.ts"),
      'import { betaDeep } from "../../beta/src/deep.js";\nvoid betaDeep;\n',
    );

    writeFileSync(join(fixture, "architecture-policy.yaml"), policyText.replaceAll("__ROOT__", fixture));

    try {
      const output = execFileSync(
        process.execPath,
        [join(repoRoot, "scripts/check-architecture.mjs"), "--fixture-root", fixture],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
      return { code: 0, output };
    } catch (error) {
      return {
        code: error.status ?? 1,
        output: String(error.stdout ?? "") + String(error.stderr ?? ""),
      };
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

const POLICY = `version: 1

global:
  maxFileLines: 5
  forbidCycles: true
  forbidDeepImports: true

modules:
  - id: alpha
    roots: [packages/alpha/src]
    managed: true
    requires: [ui]
    publicEntrypoints:
      - packages/alpha/src/index.ts
    layers:
      contract: [index.ts, importer.ts, deep.ts, consumer.ts, long.ts]
    owner: test

  - id: beta
    roots: [packages/beta/src]
    managed: true
    requires: []
    publicEntrypoints:
      - packages/beta/src/index.ts
    layers: { contract: . }
    owner: test

  - id: ui
    roots: [packages/ui/src]
    managed: true
    requires: [beta, alpha]
    publicEntrypoints:
      - packages/ui/src/index.ts
    layers:
      ui: [bad.ts]
    owner: test

exceptions: []
`;

function expect(name, condition, detail) {
  if (condition) {
    console.log(`  ok  ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail ? ": " + detail : ""}`);
  }
}

console.log("architecture checker self-test");

const result = runChecker(POLICY);
const output = result.output;

// 1. 检查器必须失败（存在违规）
expect("detects violations at all", result.code !== 0, `exit=${String(result.code)}`);

// 2. 必须先识别 meta：夹具里没有 --fixture-root 支持时会读仓库策略，
//    因此这里顺带验证"未知参数不会让检查静默通过"。
expect(
  "reports module-dependency",
  /module-dependency/.test(output),
  output.split("\n").slice(0, 6).join(" | "),
);
expect("reports deep-import", /deep-import/.test(output));
expect("resolves scoped package subpaths", output.includes('import "@vela/alpha/deep"'));
expect("retains edges from different files and relative imports", /\[cycle\]/.test(output));
expect("reports max-file-lines", /max-file-lines/.test(output));
expect("reports undeclared-layer-file", /undeclared-layer-file/.test(output));
expect("reports ui-implementation-import", /ui-implementation-import/.test(output));

console.log("");
if (failures.length > 0) {
  console.error(`self-test FAILED: ${String(failures.length)} case(s)`);
  process.exit(1);
}
console.log("self-test OK");

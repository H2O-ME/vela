#!/usr/bin/env node
/**
 * 架构分层校验。
 *
 * 对齐 ZCode `scripts/architecture/architecture-check.mjs` 的规则集，
 * 但只保留 Vela 当前规模下真正会踩的几条，并且**零外部依赖**
 * （ZCode 用 yaml + typescript 解析；Vela 的策略文件格式与源码 import 形式
 * 都很稳定，手写解析更轻，也不会给仓库根加依赖）。
 *
 * 规则：
 *   module-dependency  跨模块导入必须在 requires 里声明
 *   deep-import        跨模块只能走 publicEntrypoints
 *   layer-direction    同模块内只能由低层依赖高层（contract < domain < app < adapters < ui）
 *   cycle              禁止循环依赖
 *   domain-io          domain 层禁止 IO / 定时器 / electron
 *   browser-safe-root  services 根入口禁止 node:* 与原生依赖
 *   max-file-lines     文件行数上限
 *   ui-implementation-import
 *                      ui 层禁止直连 services/node 与相对路径直连实现文件
 *   undeclared-layer-file
 *                      managed 模块根下文件必须落在已声明 layers 路径内
 *
 * 用法：
 *   node scripts/check-architecture.mjs            # 全量
 *   node scripts/check-architecture.mjs --changed  # 只看 git 变更闭包
 */

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 被检查的根目录。
 *
 * 默认是仓库根；`--fixture-root <dir>` 允许自测脚本指向临时夹具目录，
 * 这样"检查器确实会报错"可以被机械验证，而不是靠人肉改源码试。
 */
const fixtureIndex = process.argv.indexOf("--fixture-root");
const ROOT =
  fixtureIndex >= 0 && process.argv[fixtureIndex + 1]
    ? resolve(process.argv[fixtureIndex + 1])
    : resolve(dirname(fileURLToPath(import.meta.url)), "..");
const POLICY_FILE = join(ROOT, "architecture-policy.yaml");

const SOURCE_EXTENSIONS = [".ts", ".tsx"];
const SKIP_DIRS = new Set(["node_modules", "dist", "out", "release", "coverage", ".git"]);

// ---------------------------------------------------------------------------
// 策略解析
// ---------------------------------------------------------------------------

/**
 * 解析 architecture-policy.yaml 的最小子集。
 *
 * 只支持本项目实际用到的写法：顶层 global 标量、modules 列表、
 * 每项的 roots / requires / publicEntrypoints 数组与 layers 映射、
 * exceptions 列表（按 ZCode `isException` 语义做规则级豁免）。
 * 遇到不认识的形状直接抛错——静默跳过会让策略写错却以为检查通过。
 */
function parsePolicy(text) {
  const policy = { global: {}, modules: [], exceptions: [] };
  const lines = text.split(/\r?\n/);
  let block = null;
  let current = null;
  let nestedKey = null;
  let layerIndent = 0;

  for (const raw of lines) {
    const line = raw.replace(/#.*$/, "").trimEnd();
    if (line.trim() === "" || line.trim() === "---") continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();

    if (indent === 0) {
      nestedKey = null;
      const [key, ...rest] = trimmed.split(":");
      const value = rest.join(":").trim();
      if (key === "global") {
        block = "global";
        current = null;
      } else if (key === "modules") {
        block = "modules";
        current = null;
      } else if (key === "exceptions") {
        block = "exceptions";
        current = null;
      } else if (key === "version") {
        policy.version = Number(value);
      } else {
        throw new Error(`未知的顶层键: ${key}`);
      }
      continue;
    }

    if (block === "global") {
      const [key, ...rest] = trimmed.split(":");
      policy.global[key.trim()] = coerce(rest.join(":").trim());
      continue;
    }

    if (block === "modules") {
      // 列表项起始：`- id: xxx`。
      // 用"后面跟 `key:`"而不是仅 `- ` 判断，因为数组续行也是 `- `。
      const isNewModule = trimmed.startsWith("- ") && /^-\s+[A-Za-z]+:/.test(trimmed);
      if (isNewModule) {
        current = { id: null, roots: [], requires: [], publicEntrypoints: [], layers: {} };
        policy.modules.push(current);
        nestedKey = null;
        const item = trimmed.slice(2).trim();
        if (item) applyModuleField(current, item, (next) => (nestedKey = next));
        continue;
      }
      if (!current) throw new Error("modules 下的字段前缺少列表项");
      // 多行 layers 映射：`key: value`
      if (nestedKey === "layers" && indent > layerIndent) {
        const entry = /^([A-Za-z]+):\s*(.*)$/.exec(trimmed);
        if (!entry) throw new Error(`layers 映射下无法解析: ${trimmed}`);
        const paths = entry[2].trim();
        current.layers[entry[1]] = paths.startsWith("[") ? parseInlineList(paths) : unquote(paths);
        continue;
      }
      if (nestedKey === "layers") nestedKey = null;
      if (applyModuleField(current, trimmed, (next) => {
        nestedKey = next;
        if (next === "layers") layerIndent = indent;
      }, nestedKey)) continue;
      // 数组续行：`- packages/x/src`
      if (trimmed.startsWith("- ") && nestedKey) {
        current[nestedKey].push(unquote(trimmed.slice(2).trim()));
        continue;
      }
      throw new Error(`modules 下无法解析: ${trimmed}`);
    }

    if (block === "exceptions") {
      // 列表项起始：`- id: xxx`（与 modules 同样的判定：`- ` 后跟 `key:`，
      // 因为 paths 的数组续行也是 `- `）。
      const isNewItem = trimmed.startsWith("- ") && /^-\s+[A-Za-z]+:/.test(trimmed);
      if (isNewItem) {
        current = {
          id: null,
          rule: null,
          paths: [],
          reason: null,
          expires: null,
        };
        policy.exceptions.push(current);
        nestedKey = null;
        const item = trimmed.slice(2).trim();
        if (item) applyExceptionField(current, item, (next) => (nestedKey = next));
        continue;
      }
      if (!current) throw new Error("exceptions 下的字段前缺少列表项");
      if (applyExceptionField(current, trimmed, (next) => (nestedKey = next), nestedKey))
        continue;
      if (trimmed.startsWith("- ") && nestedKey === "paths") {
        current.paths.push(unquote(trimmed.slice(2).trim()));
        continue;
      }
      throw new Error(`exceptions 下无法解析: ${trimmed}`);
    }
  }

  // 例外必须四要素齐全（ZCode 同款要求）：`reason` 是评审抓手，
  // 空 reason 的豁免等于给规则开了个无人认领的洞。
  for (const exception of policy.exceptions) {
    if (
      !exception.id ||
      !exception.rule ||
      !exception.reason ||
      exception.paths.length === 0
    ) {
      throw new Error(
        "exceptions 每项必须包含 id、rule、reason 与非空 paths",
      );
    }
    if (exception.expires && !/^\d{4}-\d{2}-\d{2}$/.test(exception.expires)) {
      throw new Error(
        `例外 ${exception.id} 的 expires 必须是 ISO 日期（YYYY-MM-DD）`,
      );
    }
  }

  return policy;
}

/**
 * 例外条目的字段解析（照 ZCode `policy.mjs` 的 exceptions 形状：
 * id / rule / paths / reason）。paths 支持内联数组与缩进续行两种写法。
 */
function applyExceptionField(exception, text, rememberNested, nestedKey) {
  if (text.startsWith("- ") && nestedKey === "paths") {
    exception.paths.push(unquote(text.slice(2).trim()));
    return true;
  }
  const match = /^([A-Za-z]+):\s*(.*)$/.exec(text);
  if (!match) return false;
  const [, key, restRaw] = match;
  const rest = restRaw.trim();
  if (key === "id") exception.id = unquote(rest);
  else if (key === "rule") exception.rule = unquote(rest);
  else if (key === "reason") exception.reason = unquote(rest);
  else if (key === "expires") exception.expires = unquote(rest) || null;
  else if (key === "paths") {
    exception.paths = parseInlineList(rest);
    // 空值时后续是缩进的 `- xxx` 续行；`[]` 表示明确为空（校验会拒绝）。
    rememberNested(rest === "" ? "paths" : null);
  } else {
    throw new Error(`例外 ${exception.id ?? "(未命名)"} 的未知字段: ${key}`);
  }
  return true;
}

/**
 * 命中查询（ZCode `isException` 语义逐字）：按仓库相对 posix 路径精确匹配，
 * 模式以 `**` 结尾时视为目录前缀。只命中 `rule` 指定的那一条规则——
 * 同一文件的其他违规照常报。
 */
function findException(policy, rule, relativeFile) {
  return policy.exceptions.find(
    (exception) =>
      exception.rule === rule &&
      exception.paths.some(
        (pattern) =>
          relativeFile === pattern ||
          relativeFile.startsWith(pattern.replace(/\*\*$/, "")),
      ),
  );
}

/**
 * 豁免是否生效：命中条目且未过期。
 * `expires` 是 ISO 日期（按字典序比较即时间序，同日仍有效）；
 * 过期后不再抑制违规——豁免必须有到期日，不能变成永久沉默。
 */
function isException(policy, rule, relativeFile) {
  const exception = findException(policy, rule, relativeFile);
  if (!exception) return false;
  return !isExpired(exception, new Date());
}

function isExpired(exception, now) {
  return Boolean(
    exception.expires && exception.expires < now.toISOString().slice(0, 10),
  );
}

function applyModuleField(module, text, rememberNested, nestedKey) {
  // 纯数组项（续行）
  if (text.startsWith("- ") && nestedKey) {
    module[nestedKey].push(unquote(text.slice(2).trim()));
    return true;
  }

  const match = /^([A-Za-z]+):\s*(.*)$/.exec(text);
  if (!match) return false;
  const [, key, restRaw] = match;
  const rest = restRaw.trim();

  if (key === "layers") {
    module.layers = parseInlineMap(rest);
    // 空内联映射（`layers:`）意味着后续是缩进的多行 key: value。
    rememberNested(rest === "" ? "layers" : null);
    return true;
  }

  if (key === "id") module.id = unquote(rest);
  else if (key === "owner") module.owner = unquote(rest);
  else if (key === "managed") module.managed = coerce(rest);
  else if (["roots", "requires", "publicEntrypoints"].includes(key)) {
    module[key] = parseInlineList(rest);
    // 空值时后续是缩进的 `- xxx` 续行；`[]` 则表示明确为空。
    rememberNested(rest === "" ? key : null);
  } else {
    throw new Error(`模块 ${module.id ?? "(未命名)"} 的未知字段: ${key}`);
  }
  return true;
}

function parseInlineList(text) {
  if (text === "" || text === "[]") return [];
  if (!text.startsWith("[") || !text.endsWith("]")) {
    throw new Error(`期望内联数组，实际: ${text}`);
  }
  return text
    .slice(1, -1)
    .split(",")
    .map((item) => unquote(item.trim()))
    .filter(Boolean);
}

function parseInlineMap(text) {
  if (text === "" || text === "{}") return {};
  if (!text.startsWith("{") || !text.endsWith("}")) {
    throw new Error(`期望内联映射，实际: ${text}`);
  }
  const map = {};
  for (const pair of text.slice(1, -1).split(",")) {
    const [key, ...rest] = pair.split(":");
    if (!key) continue;
    map[key.trim()] = unquote(rest.join(":").trim());
  }
  return map;
}

function unquote(value) {
  return value.replace(/^["']|["']$/g, "");
}

function coerce(value) {
  const plain = unquote(value);
  if (plain === "true") return true;
  if (plain === "false") return false;
  if (/^\d+$/.test(plain)) return Number(plain);
  return plain;
}

// ---------------------------------------------------------------------------
// 文件与导入解析
// ---------------------------------------------------------------------------

function walk(dir, files = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const target = join(dir, entry.name);
    if (entry.isDirectory()) walk(target, files);
    else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) files.push(target);
  }
  return files;
}

function toPosix(value) {
  return value.split(sep).join("/");
}

function moduleForFile(file, policy) {
  let best = null;
  for (const module of policy.modules) {
    for (const root of module.roots) {
      const absolute = join(ROOT, root);
      if (file === absolute || file.startsWith(absolute + sep)) {
        if (!best || absolute.length > best.absolute.length) best = { module, absolute };
      }
    }
  }
  return best;
}

/**
 * 从源码中提取 import/export-from 说明符。
 *
 * 只做字符串匹配而不是完整 AST 解析：目标代码统一使用
 * `import x from "y"` / `export * from "y"` / 动态 `import("y")`，
 * 且都在文件头或明确位置。若将来出现同名出现在字符串字面量中的情况，
 * 解析会宽松（多报），而不是漏报——漏报会让检查形同虚设。
 */
function importSpecifiers(source) {
  const specifiers = new Set();
  const patterns = [
    /\bfrom\s+["']([^"']+)["']/g,
    /\bimport\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1]) specifiers.add(match[1]);
    }
  }
  return [...specifiers];
}

function isTypeOnlyImport(source, specifier) {
  // 粗略判定：`import type ... from "x"` 或 `export type ... from "x"`
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const typeOnly = new RegExp(`(?:import|export)\\s+type\\s+[^;]*?from\\s+["']${escaped}["']`);
  return typeOnly.test(source);
}

/** 把 workspace 内的裸说明符解析到具体包与入口文件。 */
function resolveWorkspaceSpecifier(specifier, policy) {
  if (!specifier.startsWith("@vela/")) return null;
  const [, packageName, ...rest] = specifier.split("/");
  const subpath = rest.length > 0 ? "./" + rest.join("/") : ".";

  const module = policy.modules.find((entry) =>
    entry.roots.includes(`packages/${packageName}/src`),
  );
  if (!module) return { packageName, subpath, module: null };

  // 入口决定"是否深导入"。裸导入（"."）视为公开入口。
  return { packageName, subpath, module };
}

function isPublicEntrypoint(module, subpath) {
  if (subpath === ".") {
    // 包的根入口由该模块 roots 下的 index.ts 承担
    return true;
  }
  return module.roots.some((root) => {
    const base = root + "/" + subpath.slice(2);
    return [base, base + ".ts", base + ".tsx", base + ".d.ts", base + "/index.ts"].some(
      (file) => module.publicEntrypoints.includes(file),
    );
  });
}

function layerOf(file, module) {
  // Barrel 文件（模块根下的 index.ts）不参与层方向判定。
  //
  // 理由：barrel 的职责就是把本模块各层聚合后对外导出，
  // 它必然"依赖"所有层——包括比自己高的 adapters。
  // 若把 barrel 算进某一层，"app 不能依赖 adapters"会立刻把它判成违规，
  // 而实际上违规的从来不是聚合本身，而是有人绕过 barrel 直接深导入下层实现
  // （那条由 deep-import / layer-direction 检查其余文件来保证）。
  const barrelFiles = module.roots.map((root) => join(ROOT, root, "index.ts"));
  if (barrelFiles.includes(file)) return null;

  const layers = Object.entries(module.layers ?? {});
  let best = null;
  for (const [name, paths] of layers) {
    for (const root of module.roots) {
      for (const dir of Array.isArray(paths) ? paths : [paths]) {
        if (!dir) continue;
        const absolute = join(ROOT, root, dir);
        if (file === absolute || file.startsWith(absolute + sep)) {
          if (!best || absolute.length > best.absolute.length) best = { name, absolute };
        }
      }
    }
  }
  return best?.name ?? null;
}

// ---------------------------------------------------------------------------
// 检查
// ---------------------------------------------------------------------------

function loadPolicy() {
  const policy = parsePolicy(readFileSync(POLICY_FILE, "utf8"));
  if (policy.version !== 1) throw new Error("architecture-policy.yaml 缺少 version: 1");
  const ids = new Set();
  for (const module of policy.modules) {
    if (!module.id) throw new Error("模块缺少 id");
    if (ids.has(module.id)) throw new Error(`模块 id 重复: ${module.id}`);
    ids.add(module.id);
    if (module.roots.length === 0) throw new Error(`模块 ${module.id} 缺少 roots`);
  }
  for (const module of policy.modules) {
    for (const dependency of module.requires) {
      if (!ids.has(dependency)) {
        throw new Error(`模块 ${module.id} 依赖未知模块 ${dependency}`);
      }
    }
  }
  return policy;
}

const LAYER_ORDER = ["contract", "domain", "app", "adapters", "ui"];

function check() {
  const policy = loadPolicy();
  const violations = [];
  const edges = new Map();

  const files = [];
  for (const module of policy.modules) {
    for (const root of module.roots) walk(join(ROOT, root), files);
  }

  const modulesByFile = new Map();
  for (const file of files) {
    const found = moduleForFile(file, policy);
    if (found) modulesByFile.set(file, found);
  }

  for (const file of files) {
    const found = modulesByFile.get(file);
    if (!found) continue;
    const { module } = found;
    const source = readFileSync(file, "utf8");
    const lineCount = source.split(/\r?\n/).length;
    const relativeFile = toPosix(relative(ROOT, file));

    if (policy.global.maxFileLines && lineCount > policy.global.maxFileLines) {
      // 豁免命中且未过期才抑制；过期条目把到期日写进报错，
      // 维护者看到的就是"该续期还是该拆文件"的直接决策依据。
      const exception = findException(policy, "max-file-lines", relativeFile);
      const expired = exception !== undefined && isExpired(exception, new Date());
      if (!exception || expired) {
        violations.push({
          rule: "max-file-lines",
          file: relativeFile,
          detail: String(lineCount),
          message: `${lineCount} 行，超过上限 ${policy.global.maxFileLines}${
            expired
              ? `（例外 ${exception.id} 已于 ${exception.expires} 到期）`
              : ""
          }`,
        });
      }
    }

    const importerLayer = layerOf(file, module);
    const targets = edges.get(module.id) ?? new Set();
    edges.set(module.id, targets);

    // 未声明层门禁（堵「新目录天然逃逸」）：在 managed roots 下、不是 barrel、
    // 也不是 .d.ts 声明文件，却落在任何已声明 layers 路径之外的源文件直接违规。
    // 这样新增目录必须先在 policy 登记层归属（补 layers 路径），绕不开检查。
    // layerOf 对未声明路径返回 null；contract 层文件本身是合法归属（lib 等只拦 null）。
    const isBarrel = module.roots.some((root) => relativeFile === `${root}/index.ts`);
    if (!isBarrel && !relativeFile.endsWith(".d.ts") && !importerLayer) {
      const exception = findException(policy, "undeclared-layer-file", relativeFile);
      if (!exception || isExpired(exception, new Date())) {
        violations.push({
          rule: "undeclared-layer-file",
          file: relativeFile,
          detail: module.id,
          message: `文件未落在模块 ${module.id} 的任何已声明 layers 路径内；请将新目录先登记进 architecture-policy.yaml 的 layers，再写代码${exception ? `（例外 ${exception.id} 已于 ${exception.expires} 到期）` : ""}`,
        });
      }
    }

    for (const specifier of importSpecifiers(source)) {
      // ui 实现导入门禁：ui 模块（以及 desktop 的 renderer 入口）只能经契约与
      // client 代理消费服务，禁止 import @vela/services/node（Host 实现入口）或用
      // 相对路径直连 services/client 的实现文件。这是 deep-import 之外再补的一道：
      // deep-import 只拦未声明公开入口的深导入，而 @vela/services/node 本就在
      // services 的 publicEntrypoints 里（供 Host 侧导入），ui 误用它不会被 deep-import 拦住。
      const isUiFile =
        module.id === "ui" || relativeFile.startsWith("apps/desktop/src/renderer/");
      if (isUiFile) {
        const isServicesNode = specifier === "@vela/services/node";
        // 相对导入解析到目标文件的绝对路径后，只要落在其它模块 roots 内且非本模块，
        // 就视为直连实现（夹具里 alpha/beta、真实仓里 services/client 同理）。
        // 判定口径比「只匹配 services/client 字面」宽，是为了让门禁对夹具与
        // 将来新增的被依赖模块同样生效；合法的跨模块走公开入口会被 deep-import
        // 规则放行，但 ui 层连公开入口的 node 实现也不应碰——这正是本规则的增量。
        let resolvesToImpl = false;
        if (specifier.startsWith(".")) {
          const resolvedAbs = toPosix(resolve(dirname(file), specifier));
          for (const m of policy.modules) {
            if (m.id === module.id) continue;
            for (const root of m.roots) {
              if (resolvedAbs.includes(`/${root}/`) || resolvedAbs.endsWith(`/${root}`)) {
                resolvesToImpl = true;
              }
            }
          }
          // 真实仓口径兜底：相对路径字面命中 services/client 源码目录。
          if (/packages\/(services|client)\/src\//.test(resolvedAbs)) resolvesToImpl = true;
        }
        if (isServicesNode || resolvesToImpl) {
          const exception = findException(policy, "ui-implementation-import", relativeFile);
          if (!exception || isExpired(exception, new Date())) {
            violations.push({
              rule: "ui-implementation-import",
              file: relativeFile,
              detail: specifier,
              message: "ui 层禁止直连 service/client 实现文件；请经 shared 契约与 client 代理消费",
            });
          }
        }
      }
      // domain 层禁止 IO / 定时器 / electron（type-only 导入放行）
      if (
        importerLayer === "domain" &&
        !isTypeOnlyImport(source, specifier) &&
        /^(node:|fs$|path$|http$|https$|net$|child_process$|timers$|electron$|electron\/)/.test(
          specifier,
        )
      ) {
        violations.push({
          rule: "domain-io",
          file: relativeFile,
          detail: specifier,
          message: "domain 层不能依赖 IO、进程、网络、定时器或 electron",
        });
      }

      // services 根入口必须 browser-safe
      if (
        relativeFile === "packages/services/src/index.ts" &&
        /^(node:|electron$|@lydell\/node-pty$|drizzle-orm)/
          .test(specifier)
      ) {
        violations.push({
          rule: "browser-safe-root",
          file: relativeFile,
          detail: specifier,
          message: "services 根入口必须 browser-safe；Node 依赖请放 node.ts",
        });
      }

      const resolved = resolveWorkspaceSpecifier(specifier, policy);
      if (!resolved?.module) continue;
      const targetModule = resolved.module;
      if (targetModule.id === module.id) continue;
      targets.add(targetModule.id);

      if (!module.requires.includes(targetModule.id)) {
        violations.push({
          rule: "module-dependency",
          file: relativeFile,
          detail: specifier,
          message: `模块 ${module.id} 未声明依赖 ${targetModule.id}（import "${specifier}"）`,
        });
      }

      if (policy.global.forbidDeepImports && !isPublicEntrypoint(targetModule, resolved.subpath)) {
        violations.push({
          rule: "deep-import",
          file: relativeFile,
          detail: specifier,
          message: `跨模块只能通过公开入口访问 ${targetModule.id}（import "${specifier}"）`,
        });
      }
    }

    // 同模块内的层方向；跨模块的相对导入同样要过 module-dependency / deep-import。
    // 相对路径跨模块（`../../services/src/x.js`）比裸包名更隐蔽：
    // 它绕开了 package.json 的 exports，也因此绕开了"只能走公开入口"的约束。
    for (const specifier of importSpecifiers(source)) {
      if (!specifier.startsWith(".") && !specifier.startsWith("#src/")) continue;
      const target = resolveRelative(file, specifier);
      if (!target) continue;
      const targetFound = modulesByFile.get(target);
      if (!targetFound) continue;

      if (targetFound.module.id !== module.id) {
        const targetModule = targetFound.module;
        targets.add(targetModule.id);
        const relativeTarget = toPosix(relative(ROOT, target));
        if (!module.requires.includes(targetModule.id)) {
          violations.push({
            rule: "module-dependency",
            file: relativeFile,
            detail: specifier,
            message: `模块 ${module.id} 未声明依赖 ${targetModule.id}（import "${specifier}"）`,
          });
        }
        if (
          policy.global.forbidDeepImports &&
          !targetModule.publicEntrypoints.some(
            (entry) => relativeTarget === toPosix(entry),
          )
        ) {
          violations.push({
            rule: "deep-import",
            file: relativeFile,
            detail: specifier,
            message: `跨模块只能通过公开入口访问 ${targetModule.id}（import "${specifier}"）`,
          });
        }
        continue;
      }

      const targetLayer = layerOf(target, module);
      if (!importerLayer || !targetLayer) continue;
      const from = LAYER_ORDER.indexOf(importerLayer);
      const to = LAYER_ORDER.indexOf(targetLayer);
      if (from >= 0 && to >= 0 && from < to) {
        violations.push({
          rule: "layer-direction",
          file: relativeFile,
          detail: toPosix(relative(ROOT, target)),
          message: `层 ${importerLayer} 不能依赖更高层 ${targetLayer}`,
        });
      }
    }

  }

  if (policy.global.forbidCycles) {
    violations.push(...findCycles(edges));
  }

  return violations;
}

function resolveRelative(fromFile, specifier) {
  const base = specifier.startsWith("#src/")
    ? join(ROOT, "packages", packageOf(fromFile), "src", specifier.slice("#src/".length))
    : resolve(dirname(fromFile), specifier);

  // TypeScript 惯例：源码里写 `./x.js`，实际文件是 `./x.ts`。
  // 少了这条映射，检查器会认为所有跨文件依赖都不存在——那正是
  // "永远输出 OK 的检查器"最危险的形式。
  const withoutJsExtension = base.replace(/\.(js|jsx)$/, "");
  const candidates = [
    base,
    withoutJsExtension + ".ts",
    withoutJsExtension + ".tsx",
    base + ".ts",
    base + ".tsx",
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // 继续尝试下一个候选
    }
  }
  return null;
}

function packageOf(file) {
  const match = /packages[\\/]([^\\/]+)[\\/]src/.exec(file);
  return match ? match[1] : "";
}

function findCycles(edges) {
  const state = new Map();
  const stack = [];
  const seen = new Set();
  const violations = [];

  function visit(node) {
    state.set(node, 1);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      if (state.get(next) === 1) {
        const cycle = stack.slice(stack.indexOf(next)).concat(next);
        const detail = [...new Set(cycle)].sort().join(",");
        if (!seen.has(detail)) {
          seen.add(detail);
          violations.push({
            rule: "cycle",
            file: "(module graph)",
            detail,
            message: `检测到循环依赖：${cycle.join(" -> ")}`,
          });
        }
      } else if (!state.get(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const node of edges.keys()) if (!state.get(node)) visit(node);
  return violations;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

const args = new Set(process.argv.slice(2));
const all = check();
const scoped = args.has("--changed") ? filterChanged(all) : all;

function filterChanged(violations) {
  let changed;
  try {
    const options = { cwd: ROOT, encoding: "utf8" };
    const tracked = execFileSync("git", ["diff", "--name-only", "-z", "HEAD"], options);
    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], options);
    changed = new Set((tracked + untracked).split("\0").filter(Boolean));
  } catch {
    return violations;
  }
  if (changed.size === 0 || changed.has("architecture-policy.yaml") || changed.has("scripts/check-architecture.mjs")) return violations;
  return violations.filter(
    (item) => item.rule === "cycle" || changed.has(item.file),
  );
}

if (scoped.length === 0) {
  console.log(`architecture: OK (${args.has("--changed") ? "changed" : "full"})`);
  process.exit(0);
}

console.error(`architecture: ${String(scoped.length)} violation(s)\n`);
for (const item of scoped) {
  console.error(`  [${item.rule}] ${item.file}`);
  console.error(`    ${item.message}`);
  if (item.detail) console.error(`    detail: ${item.detail}`);
  console.error("");
}
process.exit(1);

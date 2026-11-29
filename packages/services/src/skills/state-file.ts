import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * JSON 配置文件的「只改自己字段」原子写。
 *
 * 照 ZCode `packages/services/src/fs/atomicFileUtils.ts:250-299` 移植：
 * - 写前重读：`update` 拿到的是**读取那一刻**磁盘上的内容，只能改自己负责的字段；
 * - 文件不存在视为空对象（可新建）；
 * - 文件损坏（读失败 / JSON 非法 / 根节点不是对象）→ **抛错、不写**。
 *   ZCode 的注释记录了修这个 bug 的原因：旧实现读失败返回空对象再整文件写回，
 *   把 config.json 里的 MCP、插件等其它配置一起冲掉了；
 * - 临时文件 + rename 原子替换，写入中途失败不会留下半截文件。
 *
 * 与 Vela `workflow/store.ts` 的 `writeTextFile` 的差异：那边是「整份文件由我
 * 独占」，这里是「文件里有别人的字段」。两种场景不能共用一套写路径，
 * 否则要么丢掉别人的字段，要么在独占场景引入不必要的读。
 */

export interface JsonObjectState {
  [key: string]: unknown;
}

/**
 * 写入前读取：不存在返回空对象；损坏抛错（调用方不应吞掉）。
 * 读取失败（非 ENOENT）也抛错——权限问题静默返回空对象同样会冲掉别人的字段。
 */
async function readJsonObjectForUpdate(
  filePath: string,
): Promise<JsonObjectState> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch (error) {
    if (isNodeErrorWithCode(error, "ENOENT")) return {};
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(`Config file ${filePath} is not valid JSON`, {
      cause: error,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Config file ${filePath} must contain a JSON object`);
  }
  return parsed as JsonObjectState;
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

/**
 * 读 → 改 → 原子替换。`update` 必须返回**新的**整个对象（不要原地改入参：
 * 读取快照可能被其它调用方共享，原地改会让"写前重读"的语义失真）。
 */
export async function updateJsonObjectFile(
  filePath: string,
  update: (current: JsonObjectState) => JsonObjectState,
): Promise<void> {
  const next = update(await readJsonObjectForUpdate(filePath));
  await atomicWriteTextFile(filePath, `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * 临时文件 + rename 原子替换。
 *
 * Windows 上刚写完的临时文件会被索引 / 杀毒服务短暂持有句柄，单次 rename
 * 偶发 EPERM；带退避的有限重试是平台惯例做法（与 `workflow/store.ts`
 * 的 `writeTextFile` 同策略，两处都保留——一个是独占文件、一个是共享文件，
 * 合并会让读改写逻辑渗进独占场景）。
 */
async function atomicWriteTextFile(
  filePath: string,
  content: string,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, content, "utf8");
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(tempPath, filePath);
        return;
      } catch (error) {
        const retryable = isNodeErrorWithCode(error, "EPERM") && attempt < 4;
        if (!retryable) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  } catch (error) {
    // 失败时清掉临时文件：留在磁盘上会被下次写入误认为"已有快照"。
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

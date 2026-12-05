import { createLoopbackPair } from "@vela/rpc";
import { createHost } from "@vela/services/node";
import { TurnFileCheckpointRepository } from "../../src/turn-file-checkpoint-repository.js";

// 独立测试进程只在文件已还原、SQLite 尚未记下结果时退出。
//
// 作业参数从 stdin 读取，身份与状态一律从 Host 自己打开的临时资料库解析：
// 会话、轮次与「是否处于中断恢复中」都是库里的真实状态，不是外部开关。
// 调用方传来的期望值只用于核对 profile 内容，避免拼错时静默跑错库。
const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
const job = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
  profile?: string;
  sessionId?: string;
  turnId?: string;
  target?: string;
  mode?: string;
};
if (!job.profile || !job.target) throw new Error("missing fixture arguments");
const profile = job.profile;
const host = await createHost(createLoopbackPair()[1], { userDataDir: profile, homeDirectory: profile, platform: "test", version: "test" });
const project = (await host.services.projectService.list())[0];
if (!project) throw new Error("fixture profile has no project");
const session = (await host.services.sessionService.list({ projectId: project.id }))[0];
if (!session) throw new Error("fixture profile has no session");
if (job.sessionId && session.id !== job.sessionId) throw new Error("fixture session mismatch");
const header = (await host.services.sessionService.rows({ sessionId: session.id }))
  .find((row) => row.kind === "turnHeader");
if (!header) throw new Error("fixture session has no turn");
if (job.turnId && header.turnId !== job.turnId) throw new Error("fixture turn mismatch");
// 上一进程在还原途中退出后，这一轮才是「继续恢复」；resume 只看库里的状态。
const interrupted = header.fileChanges?.state === "interrupted";
if (job.mode && (job.mode === "continue") !== interrupted) throw new Error("fixture resume mismatch");
// 目标文件必须属于本次会话的检查点，参数拼错时立即失败而不是空跑。
const preview = await host.services.sessionService.previewFileRewind({
  sessionId: session.id, turnId: header.turnId,
});
if (!preview.items.some((item) => item.relativePath === job.target)) {
  throw new Error("fixture target file is not part of this turn");
}
const original = TurnFileCheckpointRepository.prototype.setRewindStage;
TurnFileCheckpointRepository.prototype.setRewindStage = function (...args) {
  if (args[2] === job.target && args[3] === "restored") process.exit(73);
  return original.apply(this, args);
};
await host.services.sessionService.rewindFiles({ sessionId: session.id, turnId: header.turnId, resume: interrupted });
throw new Error("rewind never reached the selected interruption");

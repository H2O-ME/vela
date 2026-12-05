import { createLoopbackPair } from "@vela/rpc";
import { createHost } from "@vela/services/node";
import { TurnFileCheckpointRepository } from "../../src/turn-file-checkpoint-repository.js";

// 独立测试进程只在文件已还原、SQLite 尚未记下结果时退出。
const [profile, sessionId, turnId, file, mode] = process.argv.slice(2);
if (!profile || !sessionId || !turnId || !file) throw new Error("missing fixture arguments");
const host = await createHost(createLoopbackPair()[1], { userDataDir: profile, homeDirectory: profile, platform: "test", version: "test" });
const original = TurnFileCheckpointRepository.prototype.setRewindStage;
TurnFileCheckpointRepository.prototype.setRewindStage = function (...args) {
  if (args[2] === file && args[3] === "restored") process.exit(73);
  return original.apply(this, args);
};
await host.services.sessionService.rewindFiles({ sessionId, turnId, resume: mode === "continue" });
throw new Error("rewind never reached the selected interruption");

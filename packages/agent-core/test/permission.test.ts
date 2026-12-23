import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionPermissionMode } from "@vela/shared";
import {
  PolicyPermissionBroker,
  type PermissionBroker,
  type PermissionRequest,
} from "../src/permission.js";

/**
 * 权限 broker 的会话记忆测试。
 *
 * 只钉一件事：会话授权是 `allow + sessionPermissionUpdates` 的结果，
 * 不是裁决枚举里的 `allow_session`。协议形状照 ZCode
 * `PermissionBrokerResult.sessionPermissionUpdates`。
 */

const request: PermissionRequest = {
  requestId: "turn:call",
  sessionId: "ses_a",
  toolCallId: "call",
  toolName: "Write",
  sideEffect: "write",
  needsApproval: true,
  input: {},
  reason: "write",
};

function countingBroker(
  decision: "allow" | "deny",
): PermissionBroker & { calls: number } {
  const state = {
    calls: 0,
    async request() {
      state.calls += 1;
      return decision;
    },
  };
  return state;
}

test("session rules short-circuit only the remembered tool in the same session", async () => {
  const delegate = countingBroker("deny");
  const broker = new PolicyPermissionBroker(delegate);
  const signal = new AbortController().signal;

  assert.equal(await broker.request(request, signal), "deny");
  assert.equal(delegate.calls, 1);

  broker.applySessionRules("ses_a", [{ toolName: "Write" }]);

  // 记住之后不再询问。
  assert.equal(await broker.request(request, signal), "allow");
  assert.equal(delegate.calls, 1);

  // 其它工具仍然要问。
  assert.equal(
    await broker.request({ ...request, toolName: "Bash" }, signal),
    "deny",
  );
  assert.equal(delegate.calls, 2);

  // 其它会话不继承。
  assert.equal(
    await broker.request({ ...request, sessionId: "ses_b" }, signal),
    "deny",
  );
  assert.equal(delegate.calls, 3);
});

test("WebFetch 会话规则按域名主体匹配，同站不同路径不再询问", async () => {
  // 修复依据：ZCode `webFetchRuleSubjects()` 记 `domain:host` 而非原始 URL。
  const delegate = countingBroker("deny");
  const broker = new PolicyPermissionBroker(delegate);
  const signal = new AbortController().signal;
  const fetchRequest = (url: string): PermissionRequest => ({
    ...request,
    toolName: "WebFetch",
    sideEffect: "read",
    input: { url },
  });

  broker.applySessionRules("ses_a", [
    { toolName: "WebFetch", ruleContent: "domain:example.com" },
  ]);
  assert.equal(
    await broker.request(fetchRequest("https://example.com/a?q=1"), signal),
    "allow",
  );
  assert.equal(
    await broker.request(fetchRequest("https://example.com/b"), signal),
    "allow",
  );
  assert.equal(delegate.calls, 0);
  assert.equal(
    await broker.request(fetchRequest("https://other.com/a"), signal),
    "deny",
  );
  assert.equal(delegate.calls, 1);
});

test("forgetSession clears only that session", async () => {
  const delegate = countingBroker("deny");
  const broker = new PolicyPermissionBroker(delegate);
  const signal = new AbortController().signal;

  broker.applySessionRules("ses_a", [{ toolName: "Write" }]);
  broker.applySessionRules("ses_b", [{ toolName: "Write" }]);
  broker.forgetSession("ses_a");

  assert.equal(await broker.request(request, signal), "deny");
  assert.equal(
    await broker.request({ ...request, sessionId: "ses_b" }, signal),
    "allow",
  );
});

test("ruleContent narrows Bash session rules to a command prefix", async () => {
  const delegate = countingBroker("deny");
  const broker = new PolicyPermissionBroker(delegate);
  const signal = new AbortController().signal;
  const bash = (command: string): PermissionRequest => ({
    ...request,
    toolName: "Bash",
    sideEffect: "execute",
    input: { command },
  });

  // 「本会话始终允许 Bash:npm」只覆盖 npm 开头的命令。
  broker.applySessionRules("ses_a", [{ toolName: "Bash", ruleContent: "npm" }]);
  assert.equal(await broker.request(bash("npm run build"), signal), "allow");
  assert.equal(delegate.calls, 0);
  assert.equal(await broker.request(bash("npm-test --x"), signal), "deny");
  assert.equal(delegate.calls, 1);
  assert.equal(await broker.request(bash("rm -rf /tmp/x"), signal), "deny");
  assert.equal(delegate.calls, 2);

  // 无内容的规则仍然覆盖整个工具。
  broker.applySessionRules("ses_a", [{ toolName: "Bash" }]);
  assert.equal(await broker.request(bash("rm -rf /tmp/x"), signal), "allow");
  assert.equal(delegate.calls, 2);
});

test("session rules: dedupe, wildcard, tab boundary and Edit→Write", async () => {
  const delegate = countingBroker("deny");
  const broker = new PolicyPermissionBroker(delegate);
  const signal = new AbortController().signal;
  const bash = (command: string): PermissionRequest => ({
    ...request,
    sessionId: "ses_d",
    toolName: "Bash",
    sideEffect: "execute",
    input: { command },
  });

  // 重复应用同一规则不堆积（ZCode dedupePermissionRules）。
  broker.applySessionRules("ses_d", [{ toolName: "Bash", ruleContent: "npm" }]);
  broker.applySessionRules("ses_d", [{ toolName: "Bash", ruleContent: "npm" }]);
  assert.equal(await broker.request(bash("npm ci"), signal), "allow");
  assert.equal(delegate.calls, 0);

  // 尾部 `:*` 与词边界前缀等价；`npm\t--x` 这类 tab 分隔同样命中。
  broker.applySessionRules("ses_d", [
    { toolName: "Bash", ruleContent: "npm:*" },
  ]);
  assert.equal(await broker.request(bash("npm\t--x"), signal), "allow");
  assert.equal(delegate.calls, 0);

  // 含 `*` 的规则走通配。
  broker.applySessionRules("ses_d", [
    { toolName: "Bash", ruleContent: "git *status" },
  ]);
  assert.equal(await broker.request(bash("git show status"), signal), "allow");
  assert.equal(delegate.calls, 0);
  assert.equal(await broker.request(bash("git log"), signal), "deny");
  assert.equal(delegate.calls, 1);

  // Edit 规则命中 Write（写同一批文件，分开声明只会重复确认）。
  broker.applySessionRules("ses_d", [
    { toolName: "Edit", ruleContent: "/ws/only.txt" },
  ]);
  assert.equal(
    await broker.request(
      {
        ...request,
        sessionId: "ses_d",
        toolName: "Write",
        sideEffect: "write",
        input: { file_path: "/ws/only.txt", content: "x" },
      },
      signal,
    ),
    "allow",
  );
  assert.equal(delegate.calls, 1);

  // 文件工具按 file_path 记忆（不再只认 Bash.command）。
  broker.applySessionRules("ses_d", [
    { toolName: "Read", ruleContent: "/ws/a.txt" },
  ]);
  assert.equal(
    await broker.request(
      {
        ...request,
        sessionId: "ses_d",
        toolName: "Read",
        sideEffect: "read",
        input: { file_path: "/ws/a.txt" },
      },
      signal,
    ),
    "allow",
  );
  assert.equal(delegate.calls, 1);
});

test("permission modes decide whether the delegate is asked", async () => {
  const delegate = countingBroker("deny");
  const modes = new Map<string, SessionPermissionMode>([
    ["ses_yolo", "yolo"],
    ["ses_guarded", "guarded"],
    ["ses_build", "build"],
  ]);
  const broker = new PolicyPermissionBroker(
    delegate,
    (sessionId) => modes.get(sessionId) ?? "build",
  );
  const signal = new AbortController().signal;

  // yolo：完全访问，需要授权的调用一律放行。
  assert.equal(
    await broker.request({ ...request, sessionId: "ses_yolo" }, signal),
    "allow",
  );
  assert.equal(delegate.calls, 0);

  // guarded：YOLO 基础策略 + 明确危险命令单次批准，普通写入/命令自动放行。
  assert.equal(
    await broker.request({ ...request, sessionId: "ses_guarded" }, signal),
    "allow",
  );
  assert.equal(delegate.calls, 0);
  assert.equal(
    await broker.request(
      {
        ...request,
        sessionId: "ses_guarded",
        toolName: "Bash",
        sideEffect: "execute",
        input: { command: "npm test" },
      },
      signal,
    ),
    "allow",
  );
  assert.equal(delegate.calls, 0);
  assert.equal(
    await broker.request(
      {
        ...request,
        sessionId: "ses_guarded",
        toolName: "Bash",
        sideEffect: "execute",
        input: { command: "rm -rf build" },
      },
      signal,
    ),
    "deny",
  );
  assert.equal(delegate.calls, 1);

  // 项目外只读（外部路径授权）同样跟随模式：yolo/guarded 不弹审批，
  // build 才交给 Host 生成一次性 ExternalReadScope 审批。
  const externalRead = {
    kind: "directory" as const,
    path: "/outside",
  };
  assert.equal(
    await broker.request(
      { ...request, sessionId: "ses_yolo", toolName: "Read", sideEffect: "read", externalRead },
      signal,
    ),
    "allow",
  );
  assert.equal(
    await broker.request(
      { ...request, sessionId: "ses_guarded", toolName: "Read", sideEffect: "read", externalRead },
      signal,
    ),
    "allow",
  );
  assert.equal(delegate.calls, 1);
  assert.equal(
    await broker.request(
      { ...request, sessionId: "ses_build", toolName: "Read", sideEffect: "read", externalRead },
      signal,
    ),
    "deny",
  );
  assert.equal(delegate.calls, 2);

  // build：逐次询问。
  assert.equal(
    await broker.request({ ...request, sessionId: "ses_build" }, signal),
    "deny",
  );
  assert.equal(delegate.calls, 3);
});

test("guarded dangerous-command matcher follows ZCode rule catalog subset", async () => {
  const { isDangerousGuardedCommand } = await import("../src/guarded-command.js");
  assert.equal(isDangerousGuardedCommand("rm -rf build"), true);
  assert.equal(isDangerousGuardedCommand("rm a.txt b.txt"), true);
  assert.equal(isDangerousGuardedCommand("rm *.log"), true);
  assert.equal(isDangerousGuardedCommand("rm file.txt"), false);
  assert.equal(isDangerousGuardedCommand("echo rm -rf build"), false);
  assert.equal(isDangerousGuardedCommand("git reset --hard HEAD~1"), true);
  assert.equal(isDangerousGuardedCommand("git clean -fd"), true);
  assert.equal(isDangerousGuardedCommand("git clean -fdn"), false);
  assert.equal(isDangerousGuardedCommand("git push --force-with-lease origin main"), true);
  assert.equal(isDangerousGuardedCommand("git push origin main"), false);
  assert.equal(isDangerousGuardedCommand("git checkout -- ."), true);
  assert.equal(isDangerousGuardedCommand("git restore --staged ."), false);
  assert.equal(isDangerousGuardedCommand("git stash clear"), true);
  assert.equal(isDangerousGuardedCommand("git worktree remove -f ../wt"), true);
  assert.equal(isDangerousGuardedCommand("find . -name '*.tmp' -delete"), true);
  assert.equal(isDangerousGuardedCommand("rsync -av --delete src/ dst/"), true);
  assert.equal(isDangerousGuardedCommand("rsync -avn --delete src/ dst/"), false);
  assert.equal(isDangerousGuardedCommand("npm run build"), false);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  webFetchTool,
  clearWebFetchCacheForTests,
} from "../src/tools/webfetch.js";

/**
 * WebFetch 的单元级端到端测试。
 *
 * egress guard 的设计就是阻断 loopback/私网目标，所以不能像其他 IO 工具那样
 * 起本地 HTTP 服务器 —— 那条路径本身就是要被拦的（ZCode 的 webfetch 单测同样
 * mock 掉 httpClientPort）。这里 stub 掉全局 fetch：URL 校验、egress guard、
 * 重定向许可、缓存、内容抽取全部走真实现，只有 socket 层是假的。
 */

const realFetch = globalThis.fetch;

/** stub 全局 fetch：按 URL 前缀返回合成 Response；记录收到的请求 URL。 */
function stubFetch(handler: (url: string) => Response): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    seen.push(url);
    return handler(url);
  }) as typeof fetch;
  return seen;
}

const PUBLIC_HOST = "https://docs.example.test";

function htmlResponse(
  body: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html", ...headers },
  });
}

function invoke(url: string): Promise<{ text: string; isError?: boolean }> {
  return webFetchTool.invoke({ url }, {
    rootPath: process.cwd(),
    sessionId: "ses_test",
    signal: new AbortController().signal,
    reportProgress() {},
    readFileState: new Map(),
  } as Parameters<typeof webFetchTool.invoke>[1]);
}

test("抓取 HTML 抽取为 markdown；http 自动升级为 https", async () => {
  clearWebFetchCacheForTests();
  const seen = stubFetch((url) => {
    assert.ok(url.startsWith("https://"), "出站请求必须是升级后的 https");
    return htmlResponse(
      "<html><body><h1>Hello</h1><p>World &amp; more</p><script>evil()</script></body></html>",
    );
  });
  try {
    const result = await invoke(
      `http://${PUBLIC_HOST.slice("https://".length)}/hello`,
    );
    assert.equal(result.isError, undefined);
    assert.match(result.text, /# Hello/);
    assert.match(result.text, /World & more/);
    // script 内容必须被剥离。
    assert.ok(!result.text.includes("evil"));
    assert.equal(seen.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("15 分钟内命中缓存，不再出站", async () => {
  clearWebFetchCacheForTests();
  const seen = stubFetch(() =>
    htmlResponse("<html><body><h1>Hi</h1></body></html>"),
  );
  try {
    const first = await invoke(`${PUBLIC_HOST}/cached`);
    assert.match(first.text, /# Hi/);
    const second = await invoke(`${PUBLIC_HOST}/cached`);
    assert.match(second.text, /# Hi/);
    assert.equal(seen.length, 1, "第二次必须走缓存");
  } finally {
    globalThis.fetch = realFetch;
    clearWebFetchCacheForTests();
  }
});

test("同主机重定向自动跟随；跨主机重定向返回终态文本", async () => {
  clearWebFetchCacheForTests();
  const seen = stubFetch((url) => {
    if (url === `${PUBLIC_HOST}/jump-local`) {
      return new Response(null, {
        status: 302,
        headers: { location: "/hello" },
      });
    }
    if (url === `${PUBLIC_HOST}/hello`) {
      return htmlResponse("<html><body><h1>After redirect</h1></body></html>");
    }
    return new Response(null, {
      status: 301,
      headers: { location: "https://other.example.test/x" },
    });
  });
  try {
    const local = await invoke(`${PUBLIC_HOST}/jump-local`);
    assert.match(local.text, /# After redirect/);
    assert.equal(seen.length, 2, "同主机重定向自动跟随");

    const remote = await invoke(`${PUBLIC_HOST}/jump-remote`);
    assert.match(remote.text, /REDIRECT DETECTED/);
    assert.match(remote.text, /https:\/\/other\.example\.test\/x/);
  } finally {
    globalThis.fetch = realFetch;
    clearWebFetchCacheForTests();
  }
});

test("HTTP 错误返回带状态码的终态文本；Retry-After 透传", async () => {
  clearWebFetchCacheForTests();
  stubFetch(
    () =>
      new Response("nope", {
        status: 429,
        statusText: "",
        headers: { "content-type": "text/plain", "retry-after": "30" },
      }),
  );
  try {
    const result = await invoke(`${PUBLIC_HOST}/limited`);
    assert.match(result.text, /HTTP 429/);
    assert.match(result.text, /Retry-After: 30/);
  } finally {
    globalThis.fetch = realFetch;
    clearWebFetchCacheForTests();
  }
});

test("非 text-like MIME 被拒绝", async () => {
  clearWebFetchCacheForTests();
  stubFetch(
    () =>
      new Response(new Uint8Array([0, 1, 2]), {
        headers: { "content-type": "application/octet-stream" },
      }),
  );
  try {
    await assert.rejects(
      invoke(`${PUBLIC_HOST}/binary`),
      /Unsupported WebFetch content type/,
    );
  } finally {
    globalThis.fetch = realFetch;
    clearWebFetchCacheForTests();
  }
});

test("超过 10MB 的响应被拒绝（content-length 预检）", async () => {
  clearWebFetchCacheForTests();
  stubFetch(
    () =>
      new Response("x", {
        headers: {
          "content-type": "text/plain",
          "content-length": String(11 * 1024 * 1024),
        },
      }),
  );
  try {
    await assert.rejects(invoke(`${PUBLIC_HOST}/huge`), /size limit/);
  } finally {
    globalThis.fetch = realFetch;
    clearWebFetchCacheForTests();
  }
});

test("egress guard：loopback、私网、保留段 IP 字面量全部阻断", async () => {
  // URL 校验层先拦 localhost（ZCode assertPublicHost 同文案）；
  // IP 字面量由 egress guard 在每次真实 GET 前拦（webfetch-egress-guard.ts）。
  await assert.rejects(invoke("http://localhost:3000/x"), /public hostname/);
  const blockedIps = [
    "http://127.0.0.1/x",
    "http://[::1]/x",
    "http://10.0.0.1/x",
    "http://192.168.1.1/x",
    "http://169.254.169.254/latest/meta-data",
    "http://240.0.0.1/x",
  ];
  for (const url of blockedIps) {
    await assert.rejects(invoke(url), /private or local/, url);
  }
});

test("URL 校验：凭据、单段主机名、非 http(s) 协议", async () => {
  await assert.rejects(invoke("http://user:pass@example.com/x"), /credentials/);
  await assert.rejects(invoke("http://intranet/x"), /Invalid URL/);
  await assert.rejects(
    invoke("ftp://example.com/x"),
    /only supports http and https/,
  );
});

test("工具元数据：执行类、并发安全、需要授权", () => {
  assert.equal(webFetchTool.name, "WebFetch");
  assert.equal(webFetchTool.sideEffect, "execute");
  assert.equal(webFetchTool.concurrentSafe, true);
  assert.equal(webFetchTool.needsApproval, true);
});

// feedbackURI を開けなかった理由を sources[].detail の末尾に載せる（設計表の各行）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { type Address, type Hex } from "viem";
import { UnsafeTargetError } from "@/lib/net/safe-fetch";
import {
  classifyFeedbackUriReadFailure,
  hashFeedbackBody,
  readFeedbackUri,
  FEEDBACK_URI_MAX_BYTES,
  type FeedbackUriBody,
  type FeedbackUriReader,
} from "@/lib/erc8004-check/feedback-uri";
import type { FeedbackLogSlice } from "@/lib/erc8004-check/registry-read";
import { feedbackUriSourceDetail, runErc8004Check } from "@/lib/erc8004-check/run-check";

delete process.env.DATABASE_URL;

const CLIENT = "0x397558E5D63a894934362E5c3C33Ab5d0170c228" as Address;
const ZERO_HASH = `0x${"00".repeat(32)}` as Hex;
const SECRET_MARKER = "SECRET_MARKER";
/** 身元と受取先の読みの偽物。外の RPC を呼ばない。 */
const resolvePayTargets = async () => ({ owner: null, agentWallet: null, vet402PayTo: null, matchKind: null, vet402IndexedPayTo: false });

function metaReader() {
  return {
    publicClient: {
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "getClients") return [CLIENT];
        if (functionName === "readFeedback") return [100n, 0, "tag-a", "", false];
        throw new Error("unexpected");
      },
    },
  };
}

function sliceWithUri(feedbackURI: string, bodyForHash?: string): FeedbackLogSlice {
  const body = bodyForHash ?? "{}";
  return {
    clientAddress: CLIENT,
    feedbackIndex: 1n,
    value: 100n,
    valueDecimals: 0,
    tag1: "tag-a",
    tag2: "",
    endpoint: "",
    feedbackURI,
    feedbackHash: bodyForHash ? hashFeedbackBody(body) : ZERO_HASH,
    blockNumber: 1n,
    txHash: ZERO_HASH,
  };
}

function dataUriReader() {
  return async (uri: string) => ({
    body: Buffer.from(uri.split(",")[1], "base64").toString("utf8"),
    contentType: "application/json",
  });
}

async function expectUriCause(
  opts: {
    feedbackURI?: string;
    fetchFeedbackUri: FeedbackUriReader;
  },
  cause: string,
) {
  const feedbackURI = opts.feedbackURI ?? "https://example.test/feedback.json";
  const result = await runErc8004Check(
    { agentId: "1", client: CLIENT, feedbackIndex: "1" },
    {
      readers: metaReader(),
      resolvePayTargets,
      findFeedbackLog: async () => sliceWithUri(feedbackURI),
      fetchFeedbackUri: opts.fetchFeedbackUri,
    },
  );
  assert.ok(!("error" in result));
  assert.equal(result.verdict, "unreadable");
  assert.equal(result.unreadable_reason, "feedback_uri_unreadable");
  const detail = result.sources.find((s) => s.kind === "feedback_uri")?.detail ?? "";
  assert.equal(detail, feedbackUriSourceDetail(feedbackURI, cause));
  return result;
}

test("classify — http 失敗", () => {
  assert.equal(classifyFeedbackUriReadFailure(new Error("http_403")), "http_403");
});

test("classify — 5 秒の時間切れ", () => {
  const err = new Error("timed out");
  err.name = "AbortError";
  assert.equal(classifyFeedbackUriReadFailure(err), "timeout");
});

test("classify — 256 KiB 超", () => {
  assert.equal(classifyFeedbackUriReadFailure(new Error("too_large")), "too_large");
});

test("classify — https / ipfs / data 以外", () => {
  assert.equal(classifyFeedbackUriReadFailure(new Error("uri_scheme_refused")), "unsupported_scheme");
});

test("classify — 内部の住所（UnsafeTargetError）", () => {
  assert.equal(
    classifyFeedbackUriReadFailure(new UnsafeTargetError("unsafe_host", "https://evil.example/")),
    "blocked_target",
  );
});

test("classify — その他の取得失敗", () => {
  assert.equal(classifyFeedbackUriReadFailure(new Error("network down")), "fetch_failed");
});

test("classify — data 形が壊れている / 未知の enc=", () => {
  assert.equal(classifyFeedbackUriReadFailure(new Error("unsupported_encoding")), "undecodable");
});

test("runErc8004Check — http 失敗は detail に http_403", async () => {
  await expectUriCause({
    fetchFeedbackUri: async () => {
      throw new Error("http_403");
    },
  }, "http_403");
});

test("runErc8004Check — 時間切れは detail に timeout", async () => {
  await expectUriCause({
    fetchFeedbackUri: async (_uri: string, signal: AbortSignal) =>
      new Promise<FeedbackUriBody>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        });
      }),
  }, "timeout");
});

test("runErc8004Check — 大きすぎる本文は detail に too_large", async () => {
  await expectUriCause({ fetchFeedbackUri: async () => { throw new Error("too_large"); } }, "too_large");
});

test("runErc8004Check — 未対応スキームは detail に unsupported_scheme", async () => {
  await expectUriCause(
    { feedbackURI: "ftp://example.test/x", fetchFeedbackUri: async () => { throw new Error("uri_scheme_refused"); } },
    "unsupported_scheme",
  );
});

test("runErc8004Check — ブロックされた宛先は detail に blocked_target", async () => {
  await expectUriCause({
    fetchFeedbackUri: async () => {
      throw new UnsafeTargetError("unsafe_host", "https://example.test/r");
    },
  }, "blocked_target");
});

test("runErc8004Check — その他の取得失敗は detail に fetch_failed", async () => {
  const result = await expectUriCause({
    fetchFeedbackUri: async () => {
      throw new Error(SECRET_MARKER);
    },
  }, "fetch_failed");
  const json = JSON.stringify(result);
  assert.ok(!json.includes(SECRET_MARKER), "例外の文は応答に出ない");
});

test("runErc8004Check — 壊れた data / 未知の enc= は detail に undecodable", async () => {
  await expectUriCause({ fetchFeedbackUri: async () => { throw new Error("unsupported_encoding"); } }, "undecodable");
});

test("runErc8004Check — 開けたが JSON でないとき detail に not_json", async () => {
  const raw = "not-json-body";
  const uri = "data:application/json;base64," + Buffer.from(raw, "utf8").toString("base64");
  const result = await runErc8004Check(
    { agentId: "1", client: CLIENT, feedbackIndex: "1" },
    {
      readers: metaReader(),
      resolvePayTargets,
      findFeedbackLog: async () => sliceWithUri(uri, raw),
      fetchFeedbackUri: dataUriReader(),
    },
  );
  assert.ok(!("error" in result));
  assert.equal(result.verdict, "unreadable");
  assert.equal(result.unreadable_reason, "feedback_uri_unreadable");
  const detail = result.sources.find((s) => s.kind === "feedback_uri")?.detail ?? "";
  assert.equal(detail, feedbackUriSourceDetail(uri, "not_json"));
});

test("readFeedbackUri — 実タイマーで timeout に分類される", async () => {
  const hang: FeedbackUriReader = async (_uri: string, signal: AbortSignal) =>
    new Promise<FeedbackUriBody>((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        const e = new Error("aborted");
        e.name = "AbortError";
        reject(e);
      });
    });
  await assert.rejects(
    () => readFeedbackUri("https://example.test/x", hang, 40),
    (err: unknown) => classifyFeedbackUriReadFailure(err) === "timeout",
  );
});

test("readFeedbackUri — 巨大 data URI は too_large", async () => {
  const big = "data:application/json;base64," + "A".repeat(Math.ceil((FEEDBACK_URI_MAX_BYTES * 4) / 3) + 100);
  await assert.rejects(
    () => readFeedbackUri(big),
    (err: unknown) => classifyFeedbackUriReadFailure(err) === "too_large",
  );
});

test("classify — 名前を引けない・リダイレクト・http への降格は、止めた宛先と言わない", () => {
  const of = (reason: ConstructorParameters<typeof UnsafeTargetError>[0]) =>
    classifyFeedbackUriReadFailure(new UnsafeTargetError(reason, "https://example.test/"));
  assert.equal(of("unresolvable"), "fetch_failed");
  assert.equal(of("too_many_redirects"), "redirect");
  assert.equal(of("unsafe_scheme"), "unsupported_scheme");
  assert.equal(of("unsafe_host"), "blocked_target");
  assert.equal(classifyFeedbackUriReadFailure(new Error("redirect_refused")), "redirect");
});

// 例外は作り物でなく、本物の読み手（readFeedbackUri の既定）に壊れた入力を渡して出させる。
const gz = (b: Buffer) => `data:application/json;enc=gzip;base64,${b.toString("base64")}`;
for (const [name, uri, cause] of [
  ["gzip でない中身", gz(Buffer.from("nope")), "undecodable"],
  ["途中で切れた gzip", gz(gzipSync(Buffer.from("hello world")).subarray(0, 14)), "undecodable"],
  ["開くと上限を超える gzip", gz(gzipSync(Buffer.alloc(FEEDBACK_URI_MAX_BYTES + 1))), "too_large"],
  ["壊れた percent", "data:application/json,%zz", "undecodable"],
  ["comma の無い data:", "data:application/json", "undecodable"],
  ["知らない enc=", "data:application/json;enc=br;base64,AAAA", "undecodable"],
  ["http", "http://example.test/x", "unsupported_scheme"],
  ["IP の直書き", "https://127.0.0.1/x", "blocked_target"],
] as const) {
  test(`readFeedbackUri の既定の読み手 — ${name} は ${cause}`, async () => {
    await assert.rejects(() => readFeedbackUri(uri), (err: unknown) => classifyFeedbackUriReadFailure(err) === cause);
  });
}

test("readFeedbackUri — 中断が別の例外に包まれても timeout", async () => {
  const wraps: FeedbackUriReader = (_uri, signal) =>
    new Promise<FeedbackUriBody>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new TypeError("fetch failed")));
    });
  await assert.rejects(
    () => readFeedbackUri("https://example.test/x", wraps, 40),
    (err: unknown) => classifyFeedbackUriReadFailure(err) === "timeout",
  );
});

for (const [name, error, cause] of [
  ["http_403", new Error("http_403"), "http_403"],
  ["上限超え", new Error("too_large"), "too_large"],
  ["リダイレクト", new Error("redirect_refused"), "redirect"],
  ["止めた宛先", new UnsafeTargetError("unsafe_host", "https://example.test/"), "blocked_target"],
  ["引けない名前", new UnsafeTargetError("unresolvable", "https://example.test/"), "fetch_failed"],
] as const) {
  test(`readFeedbackUri — 時計が切れた後の ${name} は、時間切れと言い換えない`, async () => {
    const slow: FeedbackUriReader = async () => {
      await new Promise((r) => setTimeout(r, 40));
      throw error;
    };
    await assert.rejects(() => readFeedbackUri("https://example.test/x", slow, 10), (err: unknown) => classifyFeedbackUriReadFailure(err) === cause);
  });
}

test("runErc8004Check — 中身が JSON の null だけの時は json_null", async () => {
  await expectUriCause({ fetchFeedbackUri: async () => ({ body: " null\n", contentType: "application/json" }) }, "json_null");
});

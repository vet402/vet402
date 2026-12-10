// ============================================================
// D2 S0/S4（2026-12-10）: 落ちるべき例（変異）。設計書 §4.3。
// 世界（tests/parity-worlds.ts）を DB なしで判定し、層と理由の文の期待を確かめる。変異は judge の差し替え口
// （JudgeDeps）で関数を入れ替えて作り、期待のどれかが必ず落ちることを示す。
//   変異 4 層を pass 優先に戻す       → W7 が落ちる
//   変異 5 l0_fail の文を固定文に戻す → W6 が落ちる
//   変異 1・2・3・6・7 は出品の特定（S2）と名指し（S3）の部品が要る。今回は todo。
// あわせて、全ての世界で judge の recommendation・reason_codes が buildDecision と完全一致（I5）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_JUDGE_DEPS, judge, type JudgeDeps } from "@/lib/answer/judge";
import { L0_FAIL_TEXT } from "@/lib/answer/causes";
import { layersOf, layerStateOfReason, type LayerReasonInput } from "@/lib/answer/layers";
import { REASON_TEXT } from "@/lib/decision/reason-text";
import type { Layers } from "@/lib/answer/types";
import { WORLDS, pureVerdicts, worldById } from "./parity-worlds";

/** 試験の基準時刻（世界の時刻はここからの相対だけ。seller-facts が内部で Date.now を読むので、固定日付にしない）。 */
const NOW = new Date();

type Expect = { world: string; key: string; check: (v: ReturnType<typeof judge>) => string | null };

const textOf = (v: ReturnType<typeof judge>, code: string) => v.reasons.find((r) => r.code === code)?.text ?? null;

const EXPECTS: Expect[] = [
  { world: "W7", key: "delivered_then_paid500", check: (v) => (v.layers.l1.state === "fail" ? null : `L1=${v.layers.l1.state}（fail のはず）`) },
  { world: "W7", key: "stale_latest_failed", check: (v) => (v.layers.l1.state === "fail" ? null : `L1=${v.layers.l1.state}（fail のはず）`) },
  { world: "W7", key: "stale_only", check: (v) => (v.layers.l1.state === "stale" ? null : `L1=${v.layers.l1.state}（stale のはず）`) },
  {
    world: "W6",
    key: "mixed",
    check: (v) => {
      const r = v.reasons.find((x) => x.code === "l0_fail");
      if (!r) return "l0_fail が無い";
      if (r.cause?.code !== "price_mismatch") return `cause=${r.cause?.code}`;
      return r.text === L0_FAIL_TEXT.price_mismatch ? null : `文が price_mismatch の文でない: ${r.text}`;
    },
  },
  { world: "W5", key: "old", check: (v) => (/do not name the cause/.test(textOf(v, "l0_fail") ?? "") ? null : `文: ${textOf(v, "l0_fail")}`) },
  { world: "W1", key: "mpp", check: (v) => (textOf(v, "l0_fail") === L0_FAIL_TEXT.no_mpp_challenge ? null : `文: ${textOf(v, "l0_fail")}`) },
  { world: "W1", key: "base", check: (v) => (textOf(v, "l0_fail") === L0_FAIL_TEXT.no_402 ? null : `文: ${textOf(v, "l0_fail")}`) },
];

function failuresWith(deps: JudgeDeps): string[] {
  const out: string[] = [];
  for (const e of EXPECTS) {
    const pv = pureVerdicts(worldById(e.world), NOW).find((x) => x.key === e.key);
    if (!pv) {
      out.push(`${e.world}/${e.key}: 出品が無い`);
      continue;
    }
    const why = e.check(judge(pv.built, { mode: "observe", deps }));
    if (why) out.push(`${e.world}/${e.key}: ${why}`);
  }
  return out;
}

/** 変異 4: 以前の表示（origin の src/lib/verdict/layers.ts）と同じく、先に見つかった pass が勝つ。 */
const passFirstLayersOf: typeof layersOf = (reasons, opts) => {
  const real = layersOf(reasons, opts);
  const out = { ...real } as Layers;
  for (const name of ["l1", "l2"] as const) {
    const firstPass = reasons.find((r: LayerReasonInput) => {
      const hit = layerStateOfReason(r);
      return hit?.layer === name && hit.state === "pass";
    });
    if (firstPass) out[name] = { ...real[name], state: "pass", decided_by: [firstPass.code] };
  }
  return out;
};

test("世界の期待が今の judge で全部通る（W1・W5・W6・W7）", () => {
  assert.deepEqual(failuresWith(DEFAULT_JUDGE_DEPS), []);
});

test("変異 4（層を pass 優先に戻す）で W7 が落ちる", () => {
  const f = failuresWith({ ...DEFAULT_JUDGE_DEPS, layersOf: passFirstLayersOf });
  assert.ok(f.some((x) => x.startsWith("W7/")), JSON.stringify(f));
});

test("変異 5（l0_fail の文を固定文に戻す）で W6 が落ちる", () => {
  const f = failuresWith({ ...DEFAULT_JUDGE_DEPS, l0FailTextOf: () => REASON_TEXT.l0_fail });
  assert.ok(f.some((x) => x.startsWith("W6/")), JSON.stringify(f));
});

test("全ての世界で judge の recommendation・reason_codes が buildDecision と完全一致", () => {
  let n = 0;
  for (const w of WORLDS) {
    for (const pv of pureVerdicts(w, NOW)) {
      const v = judge(pv.built, { mode: "throw" });
      assert.equal(v.decision.recommendation, pv.built.recommendation, `${w.id}/${pv.key}`);
      assert.deepEqual(v.decision.reason_codes, pv.built.reason_codes, `${w.id}/${pv.key}`);
      assert.deepEqual(v.reasons.map((r) => r.code), pv.built.reason_codes, `${w.id}/${pv.key}`);
      n++;
    }
  }
  assert.ok(n >= 15, `出品 ${n} 件`);
});

test("変異 1: PICK は last_seen ではなく first_seen で決まる（D07）", () => {
  const { compareEndpointRowsForResourcePick } = require("@/lib/answer/pick") as typeof import("@/lib/answer/pick");
  const a = { status: "active", first_seen_key: "2026-11-01T00:00:00.000000", observatory_id: "00000000-0000-4000-8000-000000000001" };
  const b = { status: "active", first_seen_key: "2026-11-20T00:00:00.000000", observatory_id: "00000000-0000-4000-8000-000000000002" };
  assert.ok(compareEndpointRowsForResourcePick(a, b) < 0, "古い first_seen が先");
  assert.ok(compareEndpointRowsForResourcePick(b, a) > 0);
});

test("変異 2: 名指し無しの URL だけの check は兄弟の主出品を返す（記録ページは endpoint 付き・parity W1）", () => {
  const { pinnedListingMatches } = require("@/lib/answer/identify") as typeof import("@/lib/answer/identify");
  const ref = {
    observatory_id: "47d82ece-0000-4000-8000-000000000001",
    method: "POST",
    resource_id: "abc",
    canonical_url: "https://w1.parity.test/api/v1/categories",
  };
  assert.equal(pinnedListingMatches(ref, ref.canonical_url, "POST"), true);
  assert.equal(pinnedListingMatches(ref, ref.canonical_url, "GET"), false);
});

test("変異 3: 別名の行が無いと SDK 表記の resource_id だけでは組に入らない（D09）", () => {
  const { resourceId, resourceIdAliases } = require("@/lib/ids/canonical") as typeof import("@/lib/ids/canonical");
  const listed = "https://w3.parity.test/v1/quote";
  const aliases = resourceIdAliases("GET", listed);
  assert.ok(aliases.length > 0);
  const { pickPrimaryForUrlMethods } = require("@/lib/answer/identify") as typeof import("@/lib/answer/identify");
  const canonId = resourceId("GET", listed);
  const sdkOnlyId = aliases[0]!;
  assert.equal(
    pickPrimaryForUrlMethods(
      [{ observatory_id: "x", resource_id: canonId, canonical_url: listed, method: "GET", status: "active", first_seen_key: "2026-01-01T00:00:00.000000", matched_how: "exact", network: null }],
      listed,
      "GET",
    )?.observatory_id,
    "x",
  );
  assert.equal(
    pickPrimaryForUrlMethods(
      [{ observatory_id: "x", resource_id: canonId, canonical_url: listed, method: "GET", status: "active", first_seen_key: "2026-01-01T00:00:00.000000", matched_how: "exact", network: null }],
      listed,
      "GET",
    )?.observatory_id,
    pickPrimaryForUrlMethods(
      [{ observatory_id: "x", resource_id: canonId, canonical_url: listed, method: "GET", status: "active", first_seen_key: "2026-01-01T00:00:00.000000", matched_how: "alias", network: null }],
      listed,
      "GET",
    )?.observatory_id,
  );
  void sdkOnlyId;
});

for (const [n, what] of [
  ["6", "兄弟の decide に例外 → 主の答えが 200 のまま（D18・S5 の兄弟の隔離が要る）"],
  ["7", "presign で resolve をやり直す → W1 で payees が食い違う（D10・S2 の answer が要る）"],
] as const) {
  test(`変異 ${n}: ${what}`, { todo: `S5/S2 の続き（${what}）` }, () => {});
}

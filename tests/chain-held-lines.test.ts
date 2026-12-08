import { test } from "node:test";
import assert from "node:assert/strict";
import { chainHeldLines } from "@/lib/observatory/chain-page-words";

test("Tempo-style held copy avoids 202 misread and names 4xx range", () => {
  const lines = chainHeldLines({ settled: 373, delivered: 120, inconclusiveSettled: 202 });
  const text = lines.join(" ");
  assert.match(text, /400 to 499/);
  assert.match(text, /The other 51 settled purchases/);
  assert.doesNotMatch(text, /\b202 settled\b/);
  assert.doesNotMatch(text, /\b202 purchases\b/);
  // 2026-12-08.1: 見ていない行が 0 なら残りは 5xx と空の本文だけ（202 と HTTP なしは N の説明に入れない）。
  assert.match(text, /got a 5xx or an empty body/);
  assert.doesNotMatch(text, /202 Accepted/);
});

test("2026-12-08.1: 結果を見ていない行は The other N から外し、別の文で数える", () => {
  const lines = chainHeldLines({ settled: 373, delivered: 120, inconclusiveSettled: 202, settledResultUnseen: 31 });
  const text = lines.join(" ");
  assert.match(text, /The other 20 settled purchases that are not delivered got a 5xx or an empty body\./);
  assert.match(text, /vet402 did not see the result of 31 settled purchases: a 202 Accepted/);
  assert.match(text, /not counted as not delivered/);
  const other = lines.find((l) => l.startsWith("The other"))!;
  assert.doesNotMatch(other, /202|no HTTP status/);
});

test("2026-12-08.1: 見ていない行が残り全部なら The other の文は出さない・保留が 0 でも見ていない文は出す", () => {
  const a = chainHeldLines({ settled: 20, delivered: 10, inconclusiveSettled: 4, settledResultUnseen: 6 }).join(" ");
  assert.doesNotMatch(a, /The other/);
  assert.match(a, /did not see the result of 6 settled purchases/);
  const b = chainHeldLines({ settled: 5, delivered: 4, inconclusiveSettled: 0, settledResultUnseen: 1 });
  assert.deepEqual(b.length, 1);
  assert.match(b[0]!, /did not see the result of 1 settled purchase:/);
});

test("chainHeldLines empty when inconclusiveSettled is 0", () => {
  assert.deepEqual(chainHeldLines({ settled: 10, delivered: 8, inconclusiveSettled: 0 }), []);
});

test("chainHeldLines omits other line when remainder is 0", () => {
  const lines = chainHeldLines({ settled: 10, delivered: 7, inconclusiveSettled: 3 });
  const text = lines.join(" ");
  assert.match(text, /400 to 499/);
  assert.doesNotMatch(text, /The other/);
});
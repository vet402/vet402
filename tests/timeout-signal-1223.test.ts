import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { timeoutSignal } from "@/lib/util/timeout-signal";

test("timeoutSignal: 小数・0・負・NaN・無限大でも投げない（8997.5 で BNB の照合が落ちた）", () => {
  for (const ms of [8997.5, 0.4, 0, -1, -0.5, Number.NaN, Infinity, 2 ** 40]) {
    assert.ok(timeoutSignal(ms) instanceof AbortSignal, String(ms));
  }
});

test("timeoutSignal: 使い切った予算はすぐ切れ、残っている予算は切れない", async () => {
  const spent = [timeoutSignal(0), timeoutSignal(-5), timeoutSignal(Number.NaN)];
  const left = [timeoutSignal(60_000.5), timeoutSignal(Infinity)];
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(spent.map((s) => s.aborted), [true, true, true]);
  assert.deepEqual(left.map((s) => s.aborted), [false, false]);
});

test("timeoutSignal: 端数は切り捨てる（予算を超えない）", (t) => {
  const seen: number[] = [];
  const real = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    seen.push(ms);
    return real.call(AbortSignal, ms);
  });
  timeoutSignal(8997.5);
  timeoutSignal(1.9);
  assert.deepEqual(seen, [8997, 1]);
});

// 計算した値を直に渡す所が増えたら落とす。下の protect と tokyo は整数しか渡らない（定数、または定数と Date.now() の差の小さい方）。
const INTEGER_ONLY = new Set(["src/lib/util/timeout-signal.ts", "src/lib/protect/affiliated-lists.ts", "src/app/api/tokyo/seller/route.ts"]);
test("src の AbortSignal.timeout は定数だけ。計算した値は timeoutSignal を通す", () => {
  const files = execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.tsx?$/.test(f) && !INTEGER_ONLY.has(f));
  assert.ok(files.length > 100);
  const bad = files.flatMap((f) =>
    [...readFileSync(f, "utf8").matchAll(/AbortSignal\.timeout\((?!\))(?!(?:[A-Z][A-Z0-9_]*|[0-9_]+)\))[^\n]*/g)].map((m) => `${f}: ${m[0]}`),
  );
  assert.deepEqual(bad, []);
});

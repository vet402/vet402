// 2026-12-04: Avalanche の直読みは index-settlements の最後の段で、締切（285 秒）までに順番が来ず、
// 一度も行を読んでいなかった（本番で読んだ行 0・未読 38。11/6 realtor-ca の遅れた決済が settle_failed のまま）。
// 自分の 300 秒を持つ recover-late-chains へ移す。二つの cron のレーンは重ねない。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function lanesOf(path: string, re: RegExp): string[] {
  const m = readFileSync(path, "utf8").match(re);
  assert.ok(m, `lanes not found in ${path}`);
  return [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]);
}

test("Avalanche late reads run in recover-late-chains, and the two crons share no lane", () => {
  const late = lanesOf("src/app/api/cron/recover-late-chains/route.ts", /RECOVER_LATE_CHAINS_LANES = \[([^\]]*)\]/);
  const index = lanesOf("src/app/api/cron/index-settlements/route.ts", /lanes: \[([^\]]*)\]/);
  assert.ok(late.includes("avalanche"));
  assert.ok(!index.includes("avalanche"));
  assert.deepEqual(late.filter((l) => index.includes(l)), []);
});

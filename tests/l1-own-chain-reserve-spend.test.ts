// own_chain 向けの reserveSpend 引数を渡さない呼び出しは SQL を変えない（2026-12-26）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(process.cwd(), "src", "lib", "observatory", "l1-runner.ts"), "utf8");

test("reserveSpend: 引数なしの dup は windowDays と資格の 3 条件だけ", () => {
  assert.match(src, /const dupUsesNetworkWindows =/);
  assert.match(
    src,
    /dupUsesNetworkWindows\s*\n\s*\? sql`dup AS \(\s*\n\s*SELECT \(\s*\n\s*EXISTS \(\s*\n\s*SELECT 1 FROM x402_l1_purchases pu/,
  );
  assert.match(
    src,
    /: sql`dup AS \(\s*\n\s*SELECT EXISTS \(\s*\n\s*SELECT 1 FROM x402_l1_purchases pu\s*\n\s*WHERE pu\.endpoint_id = \$\{endpointId\}::uuid\s*\n\s*AND pu\.attempted_at > now\(\) - make_interval\(days => \$\{windowDays\}\)\s*\n\s*\$\{dupCredentialWhere\}/,
  );
});

test("reserveSpend: own_chain_lifetime CTE は ownChainLifetimeCapUnits があるときだけ", () => {
  assert.match(src, /input\.ownChainLifetimeCapUnits !== undefined \? String\(input\.ownChainLifetimeCapUnits\) : null/);
  assert.match(src, /own_chain_lifetime AS \(/);
  assert.match(src, /raw_response_meta->>'selection' = \$\{OWN_CHAIN_SELECTION\}/);
});

test("reserveSpend: own_chain_total_claim / listing_claim は ownChainLifetimeCapUnits があるときだけ", () => {
  assert.match(src, /own_chain_total_claim AS \(/);
  assert.match(src, /own_chain_listing_claim AS \(/);
  assert.match(src, /OWN_CHAIN_SPEND_POOL_DAY/);
  assert.match(
    src,
    /lower\(coalesce\(pu\.network, ''\)\) IN \(lower\(\$\{input\.dupNetwork!\}\), 'base'\)/,
  );
});
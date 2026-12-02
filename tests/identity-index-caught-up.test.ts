// index-owners の caughtUp は WalletSet ログ索引まで含む（2026-12-01 q02_wallet_lag）。
// 状態読みの lap 完了だけでは catch-up を止めない。identity_registry_wallets の遅れが
// bare-wallet 採点を落とした回帰を、純関数とソースの配線で固定する。
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { identityIndexCaughtUp } from "@/lib/indexer/identity-index-run";

test("caughtUp needs owner and WalletSet log at tip, not a state lap alone", () => {
  assert.equal(
    identityIndexCaughtUp({ ownerCaughtUp: true, walletLogCaughtUp: false }),
    false,
    "a finished state lap must not stop catch-up while logs lag",
  );
  assert.equal(identityIndexCaughtUp({ ownerCaughtUp: false, walletLogCaughtUp: true }), false);
  assert.equal(identityIndexCaughtUp({ ownerCaughtUp: true, walletLogCaughtUp: true }), true);
});

test("identity-index-run wires caughtUp through identityIndexCaughtUp and walletLogCaughtUp", () => {
  const src = readFileSync("src/lib/indexer/identity-index-run.ts", "utf8");
  assert.match(src, /identityIndexCaughtUp\(/);
  assert.match(src, /walletLogCaughtUp/);
  assert.doesNotMatch(
    src,
    /caughtUp:\s*Boolean\(ownerResult\?\.caughtUp\s*&&\s*"caughtUp"\s+in\s+walletResult/,
    "caughtUp must not follow the state wallet lap alone",
  );
});

test("catch-up-owner-index.sh still keys off top-level caughtUp only", () => {
  const sh = readFileSync("scripts/catch-up-owner-index.sh", "utf8");
  assert.match(sh, /JSON\.parse\(s\)\.caughtUp===true/);
  const fn = sh.match(/body_caught_up\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.doesNotMatch(fn, /walletIndex/, "body_caught_up must not read walletIndex.caughtUp");
});
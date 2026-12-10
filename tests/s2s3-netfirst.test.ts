// ============================================================
// D2 §8 (b): network 無しの問いでは SDK 既定の網（Base）の掲載中を PICK の手前に 1 段。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAIN_PROFILES } from "../packages/sdk/src/chain-profile.js";
import { SDK_DEFAULT_PAYMENT_NETWORK, pickPrimaryListing } from "@/lib/answer/pick";
import { pickPrimaryForUrlMethods } from "@/lib/answer/identify";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";

const BASE = CHAIN_PROFILES.base.network;
const rid = "a".repeat(64);
const url = "https://sibling.example/api";

function row(
  id: string,
  network: string | null,
  first: string,
  status: "active" | "delisted" = "active",
): {
  observatory_id: string;
  resource_id: string;
  canonical_url: string;
  method: string;
  network: string | null;
  status: string;
  first_seen_key: string;
  matched_how: "exact";
} {
  return {
    observatory_id: id,
    resource_id: rid,
    canonical_url: url,
    method: "POST",
    network,
    status,
    first_seen_key: first,
    matched_how: "exact",
  };
}

test("SDK_DEFAULT_PAYMENT_NETWORK は chain-profile の base と一致する", () => {
  assert.equal(SDK_DEFAULT_PAYMENT_NETWORK, CHAIN_PROFILES.base.network);
});

test("Solana が先に載り Base も掲載中・network 無し → 主は Base", () => {
  const sol = row("00000000-0000-4000-8000-000000000001", SOLANA_MAINNET_CAIP2, "2026-01-01T00:00:00.000000");
  const base = row("00000000-0000-4000-8000-000000000002", BASE, "2026-02-01T00:00:00.000000");
  const pick = pickPrimaryForUrlMethods([sol, base], url, "POST");
  assert.equal(pick?.observatory_id, base.observatory_id);
});

test("同じ組・network=solana → 主は Solana", () => {
  const sol = row("00000000-0000-4000-8000-000000000001", SOLANA_MAINNET_CAIP2, "2026-01-01T00:00:00.000000");
  const base = row("00000000-0000-4000-8000-000000000002", BASE, "2026-02-01T00:00:00.000000");
  const pick = pickPrimaryForUrlMethods([sol, base], url, "POST", { network: SOLANA_MAINNET_CAIP2 });
  assert.equal(pick?.observatory_id, sol.observatory_id);
});

test("Base が無い組・network 無し → 従来の PICK（Solana が先）", () => {
  const sol = row("00000000-0000-4000-8000-000000000001", SOLANA_MAINNET_CAIP2, "2026-01-01T00:00:00.000000");
  const celo = row("00000000-0000-4000-8000-000000000003", "eip155:42220", "2026-03-01T00:00:00.000000");
  const pick = pickPrimaryForUrlMethods([sol, celo], url, "POST");
  assert.equal(pick?.observatory_id, sol.observatory_id);
});

test("Base が掲載停止のみ・network 無し → 従来の PICK（掲載中だけを見る）", () => {
  const baseDelisted = row("00000000-0000-4000-8000-000000000002", BASE, "2026-01-01T00:00:00.000000", "delisted");
  const sol = row("00000000-0000-4000-8000-000000000001", SOLANA_MAINNET_CAIP2, "2026-02-01T00:00:00.000000");
  const pick = pickPrimaryListing([baseDelisted, sol]);
  assert.equal(pick?.observatory_id, sol.observatory_id);
});
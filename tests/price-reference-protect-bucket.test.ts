import { test } from "node:test";
import assert from "node:assert/strict";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { countProtectVerdicts, filterProtectRowsForOrigins } from "@/lib/price-reference/protect-bucket";

let rowSeq = 0;
function row(origin: string, verdict: "pass" | "fail"): ProtectOutcomeRow {
  const n = (++rowSeq).toString(16).padStart(2, "0");
  return {
    idempotencyKey: `0x${n.repeat(32)}`,
    paymentInfoHash: `0x${n.repeat(32)}`,
    itemIndex: 0,
    lane: "lite",
    amount: "1",
    verdict,
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: false,
    origin,
    receiver: `0x${"cd".repeat(20)}`,
    chain: "eip155:8453",
  };
}

test("filterProtectRowsForOrigins keeps only rows for bucket-exclusive origins", () => {
  const rows = [row("https://pure.example", "pass"), row("https://mixed.example", "fail")];
  const kept = filterProtectRowsForOrigins(rows, new Set(["https://pure.example"]));
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.origin, "https://pure.example");
});

test("protect pass rate ignores other-bucket host outcomes when origins set is exclusive", () => {
  const affiliated = verifiedEmptyAffiliatedListsState();
  const onlyPure = filterProtectRowsForOrigins(
    [row("https://pure.example", "pass"), row("https://pure.example", "pass"), row("https://mixed.example", "fail")],
    new Set(["https://pure.example"]),
  );
  const counts = countProtectVerdicts(onlyPure, affiliated);
  assert.equal(counts.pass, 2);
  assert.equal(counts.fail, 0);
});
import assert from "node:assert/strict";
import { test } from "node:test";
import { withCanonicalNetwork } from "@/lib/api/accept-network";
import { batchItemTermsMatch } from "@/lib/api/check-batch-terms";
import { compareAccepts } from "@/lib/api/presign-handler";

const PAY_TO = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ASSET = "0xceba9300f2b948710d2653dd7b07f33a8b32118c";
const NAMES: Record<string, string[]> = {
  "eip155:8453": ["base", "Base", "eip155:8453", "EIP155:8453"],
  "eip155:42220": ["celo", "CELO", "eip155:42220"],
  "eip155:137": ["polygon"],
  "eip155:5042": ["arc"],
  "eip155:8217": ["kaia"],
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": ["solana", "solana-mainnet", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
};

function decision(network: string) {
  return {
    recommendation: "ALLOW",
    verified_terms: { scheme: "exact", network, asset: ASSET, amount: "1000", pay_to: PAY_TO },
    verified_pay_to_by_network: [{ network, pay_to: PAY_TO }],
    facts: { payees: [] },
  } as never;
}

for (const [canonical, names] of Object.entries(NAMES)) {
  for (const name of names) {
    test(`${name}: the same terms match under every name of the chain`, () => {
      const accept = { scheme: "exact", network: name, asset: ASSET, amount: "1000", payTo: PAY_TO };
      assert.deepEqual(batchItemTermsMatch(decision(canonical), accept), { terms_match: "match", terms_reason_codes: [] });
      const [row] = compareAccepts([accept], decision(canonical));
      assert.equal(row!.terms_match, true);
      assert.deepEqual(row!.reason_codes, []);
    });
    test(`${name}: another payTo still does not match`, () => {
      const accept = { scheme: "exact", network: name, asset: ASSET, amount: "1000", payTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" };
      assert.equal(batchItemTermsMatch(decision(canonical), accept).terms_match, "payto_unverified");
      assert.equal(compareAccepts([accept], decision(canonical))[0]!.terms_match, false);
    });
  }
}

test("another chain does not match, and values that are not terms pass through", () => {
  const accept = { scheme: "exact", network: "base", asset: ASSET, amount: "1000", payTo: PAY_TO };
  assert.notEqual(batchItemTermsMatch(decision("eip155:42220"), accept).terms_match, "match");
  assert.equal(withCanonicalNetwork(null), null);
  assert.equal(withCanonicalNetwork("x"), "x");
  assert.deepEqual(withCanonicalNetwork({ network: 1 }), { network: 1 });
});

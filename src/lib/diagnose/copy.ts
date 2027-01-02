// 診断の公開英文。主語は vet402。we / our / us、セミコロン、ダッシュは置かない。
// 既存の識別子（CAIP-2、batch-settlement、auth-capture、feePayer）だけハイフンを許す。

export const CHECK_IDS = [
  "returns_402",
  "x402_shape",
  "header_body",
  "resource_url",
  "amount_atomic",
  "network_caip2",
  "asset_usdc",
  "payto",
  "testnet_only",
  "solana_fee_payer",
  "scheme",
  "signing_params",
  "account_readiness",
] as const;

export type CheckId = (typeof CHECK_IDS)[number];

/** API の check id は後方互換のため据え置き。画面・ドキュメント用の短い英語ラベル。 */
export const CHECK_LABELS: Record<CheckId, string> = {
  returns_402: "HTTP 402",
  x402_shape: "x402 challenge",
  header_body: "Header and body",
  resource_url: "Resource URL",
  amount_atomic: "Amount",
  network_caip2: "Network",
  asset_usdc: "Pinned settlement asset",
  payto: "payTo",
  testnet_only: "Mainnet option",
  solana_fee_payer: "Solana feePayer",
  scheme: "Scheme",
  signing_params: "Signing fields",
  account_readiness: "Account readiness",
};

export function checkLabel(id: CheckId): string {
  return CHECK_LABELS[id];
}

export const VERDICTS = ["ALLOW", "WARN", "BLOCK"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** /api/v1/diagnose: ALLOW names a live 402 read, not a purchase-record decision. */
export const DIAGNOSE_ALLOW_DOC =
  "This verdict reads the 402 only. For the purchase record, use GET /api/v1/check.";

/** 答えの先頭に置く: 何を調べた答えか。verdict の語は判定の口と同じなので、値より先に読めるようにする。 */
export const DIAGNOSE_WHAT_THIS_CHECKED =
  "The format of one unpaid 402 response. ALLOW here means the format passed. WARN means vet402 could read an offer, and format.why names what to look at. " +
  "BLOCK means vet402 found no offer it can recommend, and format.why names the reason. None of the three is a verdict on the seller, so GET /api/v1/check can say something else, and none means that this URL is safe to pay.";

/**
 * 記録の判定が読めた時の payment_record。この答えの verdict（402 の形だけ）と食い違って見えるので、記録の語を先に言う。
 * recommendation が null は、掲載はあるが判定が無い時。
 */
export function diagnoseRecordVerdictText(recommendation: "ALLOW" | "WARN" | "BLOCK" | null, checkUrl: string): string {
  const word = recommendation ?? "NO VERDICT";
  const then = recommendation === "BLOCK" ? " A 402 that passes this test does not clear that BLOCK." : "";
  return `${word} on the purchase record. The verdict below reads the format of the 402 and nothing else, so the two can differ.${then} The reasons are at ${checkUrl}`;
}

/** 購入の記録は読んでいないことと、その読み先。 */
export function diagnosePaymentRecordText(catalog: { listed: boolean; check_url: string | null } | null): string {
  if (catalog?.check_url) return `Not read for this answer. The verdict there is about past purchases, so it can differ from this one. What happened when vet402 paid is at ${catalog.check_url}`;
  if (catalog) return "vet402 found no listing for this URL and method, so there is no paid test to show.";
  return "Not read for this answer. For the purchase record, use GET /api/v1/check.";
}

export type CheckStatus = "pass" | "warn" | "fail" | "info";

const FIX: Record<CheckId, Partial<Record<CheckStatus, string>>> = {
  returns_402: {
    pass: "vet402 received HTTP 402.",
    fail: "vet402 did not receive HTTP 402. Return 402 with an x402 challenge before asking for payment.",
  },
  x402_shape: {
    pass: "vet402 read an x402 v1 or v2 challenge.",
    fail: "vet402 could not read an x402 v1 or v2 challenge. Return x402Version 1 or 2 and at least one accept.",
  },
  header_body: {
    pass: "vet402 found the header and the body agree, or only one of them was sent. The body may list fewer offers than the header.",
    warn: "vet402 could not read the whole body because it is longer than 64 KB, so it did not compare the body with the header.",
    fail: "vet402 found the header and the body disagree. Every offer in the body must also be in the header, with the same scheme, amount, asset, network, payTo, and resource.",
  },
  resource_url: {
    pass: "vet402 found the resource URL matches the URL you asked about.",
    warn: "vet402 found no resource URL. Add the resource so the client can see what it would pay for.",
    fail: "vet402 found the resource URL points somewhere else. Set resource to the URL the client called.",
  },
  amount_atomic: {
    pass: "vet402 read the amount as a positive whole number of atomic units.",
    fail: "vet402 found an amount that is not a positive whole number of atomic units. Send the amount as an integer string.",
  },
  network_caip2: {
    pass: "vet402 read a CAIP-2 network id it knows.",
    warn: "vet402 read a legacy network name. Prefer the CAIP-2 id for that chain.",
    fail: "vet402 could not map this network to a known CAIP-2 id. Use a CAIP-2 network id.",
  },
  asset_usdc: {
    pass: "vet402 found a pinned settlement asset for that network.",
    warn: "vet402 does not recognize this asset as a pinned settlement asset for that network. Use the pinned USDC or JPYC contract if you want vet402 to read the accept.",
    fail: "vet402 found a settlement asset that belongs to a different network. Use the asset for the network you named.",
  },
  payto: {
    pass: "vet402 found a payTo address that is well formed and not a burn address.",
    fail: "vet402 found a payTo address that is missing, malformed, or a burn or zero address. Set payTo to the seller account.",
  },
  testnet_only: {
    pass: "vet402 found a mainnet option.",
    warn: "vet402 found a testnet option next to a mainnet option. Prefer the mainnet accept.",
    fail: "vet402 found only testnet options. Offer a mainnet accept if you want mainnet clients to pay.",
  },
  solana_fee_payer: {
    pass: "vet402 found a Solana feePayer and it differs from payTo.",
    fail: "vet402 needs a Solana feePayer that is present and different from payTo.",
  },
  scheme: {
    pass: "vet402 read a scheme it can pay.",
    info: "vet402 can read this scheme but does not treat it as payable. Use exact, upto, batch-settlement, or auth-capture.",
    fail: "vet402 found an accept with no scheme. Set scheme to exact, upto, batch-settlement, or auth-capture.",
  },
  signing_params: {
    pass: "vet402 found maxTimeoutSeconds, extra.name, and extra.version on the EIP-3009 exact offers. It did not compare the name and version with the token contract.",
    warn: "vet402 found an EIP-3009 exact offer with signing fields that are missing or unusable.",
  },
  account_readiness: {
    pass: "vet402 read the recipient account on a public RPC and found it ready to receive.",
    fail: "vet402 found the recipient account inactive or missing a trust line. Activate the account and open the trust line before asking for payment.",
  },
};

/** 402 でなかった応答。払いたい人が先に確かめるのは URL なので、売り手向けの直し方より前に置く。 */
export function not402Text(status: number | null, method: string, frontPage: string | null = null): { fix: string; how_to_fix: string } {
  // 入口のページが無料で開くのは普通の事。「402 を返せ」と言うと、売り手が直さなくてよい所を直す。
  if (frontPage !== null && status === 200) {
    return {
      fix: `This is the front page of ${frontPage}, and it answered HTTP 200. That is normal when the paid routes have their own paths. Test the URL of one paid route. Only if this URL itself is for sale, return HTTP 402 with an x402 challenge here.`,
      how_to_fix: "Send the URL of one paid route instead of the front page.",
    };
  }
  const seller = "If you run this seller, return HTTP 402 with an x402 challenge to an unpaid request.";
  if (status === 404 || status === 410) return { fix: `This path answered HTTP ${status}, so vet402 found nothing to pay for here. Check the URL first. ${seller}`, how_to_fix: "Check the URL, and send the method the seller expects." };
  if (status === 405) return { fix: `This path answered HTTP 405 to ${method}. Send another method first. ${seller}`, how_to_fix: `Send method=${method === "POST" ? "GET" : "POST"} instead.` };
  if (status === null) return { fix: `vet402 got no HTTP answer from this URL. Check the URL, then try again later. ${seller}`, how_to_fix: "Check the URL, then try again later." };
  return { fix: `vet402 received HTTP ${status}, and no 402. ${seller}`, how_to_fix: "Return HTTP 402 with an x402 challenge to an unpaid request." };
}

/** 402 の resource がクエリだけ違う時。仕様は一致を求めておらず、公式のクライアントは値を写すだけなので、止めずに言う。 */
export const RESOURCE_QUERY_FIX =
  "vet402 found that the resource URL differs from the URL you asked about in its query string. The host and the path are the same. Set resource to the URL the client called.";
export const RESOURCE_QUERY_STEP = "Set the resource URL to the URL the client called, with its query string.";

export const SKIP_NOT_402 = "vet402 skipped this check because the response was not HTTP 402.";
export const SKIP_UNREADABLE = "vet402 skipped this check because the 402 was not a readable x402 challenge.";
export const SKIP_SOLANA = "vet402 found no Solana accept to check.";
export const SKIP_SIGNING = "vet402 found no EIP-3009 exact offer on an EVM chain to check.";
export const SKIP_READINESS = "vet402 found no XRPL or Stellar mainnet account to check.";
export const SKIP_READINESS_UNREAD = "vet402 could not read the recipient account from a public RPC.";
/** この検査は 402 の払い方だけを読む。入力の宣言は毎回ここで「見ていない」と言う（2026-12-30）。 */
export const INPUT_DECLARATION_ID = "input_declaration";
export const SKIP_INPUT_DECLARATION =
  "vet402 did not check the input and output your 402 declares. CDP's free validator reads them: POST https://api.cdp.coinbase.com/platform/v2/x402/validate with resource and method. Example: https://vet402.com/docs/get-found";
export const SKIP_CATALOG = "vet402 could not read the catalog, so this response does not say whether the URL is listed.";

export function fixFor(id: CheckId, status: CheckStatus): string {
  const text = FIX[id][status];
  if (!text) throw new Error(`missing fix ${id} ${status}`);
  return text;
}

/** 新しい公開英文の検査。空配列ならその文はこの決まりを通っている。 */
export function publicEnglishFaults(text: string): string[] {
  const faults: string[] = [];
  if (/\b(we|our|us)\b/i.test(text)) faults.push("person");
  if (text.includes(";")) faults.push("semicolon");
  if (text.includes("\u2014") || text.includes("\u2013")) faults.push("dash");
  return faults;
}

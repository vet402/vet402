// 2026-12-14（特命A 案1）: 上限を超えた鍵なしの呼び出しは、支払いを求める前に答えを引き、判定のある問いだけに 402 を出す。
// 試験で「判定のある問い」を作るための差し替え。WITH_VERDICT_URL だけ目録にあって判定（既定 ALLOW）が返り、ほかの URL は目録に無い。
// 判定の語（recommendation・reason_codes・score 等）が 402 に漏れないかを見るため、目印の語 VERDICT_MARKER を理由に入れる。
export const WITH_VERDICT_URL = "https://seller-with-record.example/v1/x";
export const VERDICT_MARKER = "l1_marker_delivered_1214";
const OBS_ID = "00000000-0000-0000-0000-00000000c214";
const PAY_TO = "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1";

export function keylessVerdictDeps(opts: { recommendation?: "ALLOW" | "WARN" | "BLOCK"; decideCalls?: { n: number } } = {}) {
  const recommendation = opts.recommendation ?? "ALLOW";
  return {
    now: () => new Date(),
    resolve: async (q: string) =>
      q.startsWith(WITH_VERDICT_URL)
        ? { resource: { observatory_id: OBS_ID, canonical_url: WITH_VERDICT_URL, method: "GET" }, endpoints: [] }
        : { resource: null, endpoints: [] },
    decide: async () => {
      if (opts.decideCalls) opts.decideCalls.n++;
      return {
        recommendation,
        reason_codes: ["l0_pass", VERDICT_MARKER],
        reasons: [],
        facts: {
          l0: { status: "pass" },
          l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null },
          l2: { status: "undeclared" },
          payees: [`eip155:8453:${PAY_TO}`],
        },
        verified_terms: null,
        verified_pay_to_by_network: [],
        scoredAt: new Date().toISOString(),
        freshness: { l0: null, l1: null, l2: null },
        spending_halted: false,
        evidence_age: null,
        rules_version: "2026-12-12.3",
      };
    },
    l1Purchases: async () => [],
    sellerPage: {},
    hostExtras: async () => ({}),
  } as never;
}

/** 判定の中身を表す語。402 の本文とヘッダ（PAYMENT-REQUIRED を戻したものを含む）にどれも無いことを見る。 */
export const VERDICT_WORDS = ["ALLOW", "WARN", "BLOCK", "recommendation", "reason_codes", "score", "verified_terms", VERDICT_MARKER, "l1_delivered", "not_in_catalog"];

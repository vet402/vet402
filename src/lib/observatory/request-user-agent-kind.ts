// ============================================================
// 有料の要求で実際に送った User-Agent の種類（2026-12-08・オーナー承認 14:27）。
//
// ランナー（l1-runner.ts）が httpUserAgent を代入する 3 か所で一緒に決め、支払い付き要求の結果の行の
// raw_response_meta.requestUserAgentKind に残す。送る値・署名・額・宛先・買うかどうかには使わない。
//   vet402        VET402_L1_USER_AGENT（公開の vet402 の UA）
//   browser_like  BLIND_L1_USER_AGENT を、盲検の財布なしで送った（Integrity 1.3 以降、Base 以外の網で標本に当たった購入）
//   blind         盲検の購入（盲検の財布 + BLIND_L1_USER_AGENT）
//
// 生の UA 文字列は残さない: 種類から blind-purchase.ts の定数が 1 つに決まるので、文字列を足しても分かることは増えず、
// 内部の記録（answer-check などが raw_response_meta を丸ごと読む）にブラウザ風の UA が行ごとに並ぶだけになる。
// UA の定数を変えるときは、この語彙に新しい値を足す（古い値の意味を変えない）。
//
// **公開面に出さない。** blind / browser_like は「この行は vet402 を名乗らなかった」の印で、公開すると盲検の行
// （blind_until で payer と tx を伏せている）と標本の User-Agent を見分ける手掛かりになる。
// tests/request-user-agent-kind.test.ts が、このキーを読むファイルをランナーと request-as-sent だけに固定する。
// ============================================================

export const REQUEST_USER_AGENT_KINDS = ["vet402", "browser_like", "blind"] as const;
export type RequestUserAgentKind = (typeof REQUEST_USER_AGENT_KINDS)[number];

/** 行の記録から種類を読む。キーが無い（2026-12-08 より前の行）・知らない値なら null。 */
export function requestUserAgentKindOf(value: unknown): RequestUserAgentKind | null {
  return typeof value === "string" && (REQUEST_USER_AGENT_KINDS as readonly string[]).includes(value) ? (value as RequestUserAgentKind) : null;
}

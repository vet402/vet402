// ============================================================
// 判定規則の版（発効 UTC）。読み手は rulesVersionAt(at) だけ使う。
// Integrity 1.3 の日付と版名は INTEGRITY_1_3_RELEASE の1か所だけ（null = 未発効）。
// ============================================================

export type Integrity13Release = {
  readonly effectiveAtUtc: string;
  readonly version: string;
};

/** null = Integrity 1.3 は未発効（hold）。日付と版を同時にセットする。 */
export const INTEGRITY_1_3_RELEASE: Integrity13Release | null = {
  effectiveAtUtc: "2026-12-05T00:00:00.000Z",
  version: "2026-12-05.1",
};

const BASE_RULES_ROW = { version: "2026-11-30.1", effectiveAtUtc: "2026-11-30T00:00:00.000Z" } as const;

/**
 * Integrity 1.3 より後の版（発効 UTC の昇順）。
 * 判定（ALLOW / WARN / BLOCK）の答えが変わる行と、find の照合だけが変わる行がある。
 * 判定の数え方を変えるのは 2026-12-12.1 より前の行だけ。
 *   2026-12-08.1  お金が動いた 202 Accepted・HTTP の答えなしを l1_paid_not_delivered から外し、l1_paid_result_unseen（WARN）にした。
 *   2026-12-08.2  202 の結果の URL を支払いなしの GET で取り（async-result-follow.ts）、完了と確かめた行を届いたに数える。
 *                 数えるのは発効の後に取りに行った行だけ（asyncResult.fetchedAt ≥ 発効）。発効より前の判定と数は変わらない。
 */
export const ASYNC_RESULT_RULES_ROW = { version: "2026-12-08.2", effectiveAtUtc: "2026-12-08T06:00:00.000Z" } as const;

/**
 *   2026-12-09.1  取りに行った 202 の結果は、本文に status などの状態の語以外の中身があるときだけ届いたに数える
 *                 （`{"status":"done"}` だけの答えは届いたにしない。200 の経路の「本文が空でない」と同じ関所）。L2 も結果の本文に当てる。
 *                 数え方: fetchedAt が発効より後の行は、async-result-follow.ts が書く印 asyncResult.hasContent = true も要る
 *                 （delivery.ts asyncMetaDeliveredSql）。発効より前に取りに行った行の数は変えない。
 *                 発効を過去の時刻に置くのは 2026-12-08.2 と同じ理由（静的な面に書き出す版が時限で古くならない）。発効から
 *                 この版の配備までに古い取りに行き方で delivered と書いた行（hasContent の鍵が無い）は、2026-12-08.2 で読む（売り手の落ち度なしに外さない・監査 6 回目）。
 */
export const ASYNC_RESULT_CONTENT_RULES_ROW = { version: "2026-12-09.1", effectiveAtUtc: "2026-12-09T00:00:00.000Z" } as const;

/**
 * 2026-12-12.1  find の照合だけ。判定（ALLOW / WARN / BLOCK）の数え方は変えない。
 * 仕事の文から用途の語を取る（用途以外は落とす。語形と png/webp は用途へ畳む）。
 * 順位は Wilson 下限、配達率 80% 以上、30 日に有料の試し、のまま。
 */
export const FIND_JOB_TERMS_RULES_ROW = { version: "2026-12-12.1", effectiveAtUtc: "2026-12-12T00:00:00.000Z" } as const;

/**
 * 2026-12-12.2  find の照合だけ。判定（ALLOW / WARN / BLOCK）の数え方は変えない。
 * 候補は仕事の動作と対象に合うものに限る。説明の偶然の語（verdict の image、text-diff の scraped）は落とす。
 * 両方に合う掲載が無いときは 0 件で、有料 find は settle しない。順位は合い方、Wilson 下限、配達数、最新。
 */
export const FIND_JOB_FIT_RULES_ROW = { version: "2026-12-12.2", effectiveAtUtc: "2026-12-12T00:00:01.000Z" } as const;

/**
 * 2026-12-12.3  find の照合だけ。判定（ALLOW / WARN / BLOCK）の数え方は変えない。
 * 1語の q も、貼った URL の path も、文と同じ合い方の門を通す。
 * 引用符の中だけの語は数えない。片方だけ合う掲載は無料にも有料にも返さない。合うものが無いときは 0 件で settle しない。
 */
export const FIND_JOB_GATE_RULES_ROW = { version: "2026-12-12.3", effectiveAtUtc: "2026-12-12T01:00:00.000Z" } as const;

/**
 * 2026-12-24.1  この出品自身の配達が 1 つも無いときだけ、同じ resource・pay_to・network の兄弟行の最新の読める配達を
 *               L2 に読む。match のとき l2 = conform にするのは、402 の output schema で照合したと記録から分かる（兄弟の目録が無いときだけ分かる）・目録の必須キーが 0・
 *               照合した宣言が目録の必須キーを全部含む、のどれか。それ以外は今までどおりの語のまま。
 */
export const L2_SIBLING_DELIVERY_RULES_ROW = { version: "2026-12-24.1", effectiveAtUtc: "2026-12-24T10:00:00.000Z" } as const;

/**
 * 2026-12-24.2  この出品に L0 プローブが 1 件も無いときだけ、同じ resource_key・method・network・pay_to の
 *               兄弟の最新プローブ 1 本が指す出品の L0 をそのまま使う（この出品自身に 30 日以内の届いた購入がある時だけ）。自身に 1 件でもあれば今までどおり。
 */
export const L0_SIBLING_PROBE_RULES_ROW = { version: "2026-12-24.2", effectiveAtUtc: "2026-12-24T12:00:00.000Z" } as const;

/**
 * 2026-12-24.3  購入の記録と判定で、JSON 宣言が無いとき 402 の画像など（contentMediaType）を L2 に使う。
 *               古い詳細なし mismatch は、同じ resource・pay_to・network で新しい合格配達があれば読み替える（欠けたキーありは除く）。
 */
export const L2_BINARY_DECLARATION_RULES_ROW = { version: "2026-12-24.3", effectiveAtUtc: "2026-12-24T14:00:00.000Z" } as const;

/**
 * 2026-12-25.1  別チェーンの掲載に記録されたが、この掲載の network と pay_to で届いた購入を L1 に数える。
 * L2 は兄弟配達と同じ読み方。根拠は購入が記録されている掲載を指す。
 */
export const CROSS_NETWORK_PURCHASE_RULES_ROW = { version: "2026-12-25.1", effectiveAtUtc: "2026-12-25T11:00:00.000Z" } as const;

/**
 * 2026-12-27.1  find の照合だけ。判定（ALLOW / WARN / BLOCK）の数え方は変えない。
 * 閉じた用途の表でニュース・会社・為替など 42 の用途を読む。道と説明の両方に当てる。
 */
export const FIND_WORDS_RULES_ROW = { version: "2026-12-27.1", effectiveAtUtc: "2026-12-27T08:30:00.000Z" } as const;

/**
 * 2026-12-27.2  今の掲載の payTo が、同じ網で配達を確かめた購入のどの payTo とも違うとき、payto_changed_unverified（WARN）。
 * その payTo への配達を確かめると消える。L0 の pass どうしの比較は今までどおり併せて読む。
 */
export const LISTED_PAYTO_RULES_ROW = { version: "2026-12-27.2", effectiveAtUtc: "2026-12-27T18:30:00.000Z" } as const;

/**
 * 2026-12-30.1  届いた答えに欠けたキーが、売り手の 402 の見本にあるだけで、必須の印（schema の required）が無いとき、
 *               BLOCK でなく WARN（l2_example_mismatch）。必須の印のあるキーが 1 つでも欠けていれば今までどおり BLOCK。
 *               見本と照合したと購入の行から分からない行は、今までどおりの読み方のまま。
 * 発効の時刻はここ 1 か所で決める。
 */
export const L2_EXAMPLE_KEYS_RULES_ROW = { version: "2026-12-30.1", effectiveAtUtc: "2026-12-30T00:00:00.000Z" } as const;

/**
 * 2026-12-30.2  網を名指しした問いで、その網の配達が 30 日の中に無く、最後の配達が別の網の物だった時、ALLOW を WARN にする
 *               （network_not_delivered）。判定そのものは変えず、答えを組み立てる所で下げる（answer-summary/network-cap.ts）。
 * 発効の時刻はここ 1 か所で決める。
 */
export const NAMED_NETWORK_RULES_ROW = { version: "2026-12-30.2", effectiveAtUtc: "2026-12-30T01:00:00.000Z" } as const;

/**
 * 2026-12-31.1  pay_to_flags が空でないとき、recommendation は BLOCK で pay_to_on_public_sanctions_list を足す。
 * 届いた数と元の reason_codes は変えない。公開の OFAC SDN の一致だけが根拠。
 * BLOCK そのものは時刻で待たない（12/31 の時点で、掲載中の受取先との一致は 0 件）。
 */
export const PAY_TO_SANCTIONS_BLOCK_RULES_ROW = { version: "2026-12-31.1", effectiveAtUtc: "2026-12-31T08:30:00.000Z" } as const;

/**
 * 2027-01-01.1: 兄弟の購入に影で残した目録照合、または切れていない bodyHead の読み直しで、目録の必須キーを
 * 満たしたと l2_conform に読む（402 の見本 match だけでは not_checked のままだった形）。
 */
export const L2_CATALOG_SIBLING_SHADOW_RULES_ROW = { version: "2027-01-01.1", effectiveAtUtc: "2027-01-01T03:00:00.000Z" } as const;

/**
 * 2027-01-02.1: 宣言した見本のクエリで買った配達も、影または bodyHead が今の目録宣言と match のとき L2 に読む。
 */
export const L2_EXAMPLE_QUERY_SIBLING_RULES_ROW = { version: "2027-01-02.1", effectiveAtUtc: "2027-01-02T00:00:00.000Z" } as const;

/**
 * 2027-01-05.1  Celo（eip155:42220）を名指しし、その URL・method の Celo の掲載が無く（取り下げも無し）、別の網の掲載の 402 が
 *               vet402 の Celo の購入と同じ関門を通る時、network_unmatched でなくその掲載で判定する。件数と条件の出し方は、
 *               網を名指した今の答えと同じ。ALLOW は、30 日の中の Celo の配達が、関門を通る条件の受取先へ届いている時だけ（allow_without_l1=true は今までどおり下げない）。
 */
export const CELO_ACCEPT_VERDICT_RULES_ROW = { version: "2027-01-05.1", effectiveAtUtc: "2027-01-05T00:00:00.000Z" } as const;

/** l2ExampleMismatch の材料を decidePayer に渡す前の版の門。発効より前の時刻で計算する答えには渡さない。 */
export function l2ExampleMismatchAt(material: boolean | undefined, now: Date): boolean {
  return material === true && now.getTime() >= Date.parse(L2_EXAMPLE_KEYS_RULES_ROW.effectiveAtUtc);
}

export function l2CatalogSiblingShadowAt(now: Date): boolean {
  return now.getTime() >= Date.parse(L2_CATALOG_SIBLING_SHADOW_RULES_ROW.effectiveAtUtc);
}

export function l2ExampleQuerySiblingL2At(now: Date): boolean {
  return now.getTime() >= Date.parse(L2_EXAMPLE_QUERY_SIBLING_RULES_ROW.effectiveAtUtc);
}

export const LATER_RULES_ROWS: readonly { version: string; effectiveAtUtc: string }[] = [
  { version: "2026-12-08.1", effectiveAtUtc: "2026-12-08T00:00:00.000Z" },
  ASYNC_RESULT_RULES_ROW,
  ASYNC_RESULT_CONTENT_RULES_ROW,
  FIND_JOB_TERMS_RULES_ROW,
  FIND_JOB_FIT_RULES_ROW,
  FIND_JOB_GATE_RULES_ROW,
  L2_SIBLING_DELIVERY_RULES_ROW,
  L0_SIBLING_PROBE_RULES_ROW,
  L2_BINARY_DECLARATION_RULES_ROW,
  CROSS_NETWORK_PURCHASE_RULES_ROW,
  FIND_WORDS_RULES_ROW,
  LISTED_PAYTO_RULES_ROW,
  L2_EXAMPLE_KEYS_RULES_ROW,
  NAMED_NETWORK_RULES_ROW,
  PAY_TO_SANCTIONS_BLOCK_RULES_ROW,
  L2_CATALOG_SIBLING_SHADOW_RULES_ROW,
  L2_EXAMPLE_QUERY_SIBLING_RULES_ROW,
  CELO_ACCEPT_VERDICT_RULES_ROW,
];

/** 2026-12-08.2 の発効（ミリ秒）。取りに行って届いた 202 を数え始める時刻・cron が取りに行き始める時刻。 */
export const ASYNC_RESULT_COUNTED_SINCE_MS = Date.parse(ASYNC_RESULT_RULES_ROW.effectiveAtUtc);

/** 2026-12-09.1 の発効（ミリ秒）。これより後に取りに行った行は、結果の本文の中身の印（hasContent）も要る。 */
export const ASYNC_RESULT_CONTENT_REQUIRED_SINCE_MS = Date.parse(ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc);

/**
 * LATER_RULES_ROWS は本番の Integrity 1.3（INTEGRITY_1_3_RELEASE）の上に積んだ版。仮の release（試験・what-if）を渡した
 * ときは積まない（その release の前後だけを見る）。行は発効 UTC の昇順に並べ直す。
 */
function laterRowsFor(release: Integrity13Release | null): readonly { version: string; effectiveAtUtc: string }[] {
  return release === INTEGRITY_1_3_RELEASE ? LATER_RULES_ROWS : [];
}

export function decisionRulesVersionSchedule(
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): readonly { version: string; effectiveAtUtc: string }[] {
  const rows = release === null ? [BASE_RULES_ROW, ...laterRowsFor(release)] : [BASE_RULES_ROW, release, ...laterRowsFor(release)];
  return [...rows].sort((a, b) => Date.parse(a.effectiveAtUtc) - Date.parse(b.effectiveAtUtc));
}

/** 発効 UTC 時刻の昇順（本番の INTEGRITY_1_3_RELEASE から組み立てる）。 */
export const DECISION_RULES_VERSION_SCHEDULE = decisionRulesVersionSchedule();

export function integrity13EffectiveMs(
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): number | null {
  if (release === null) return null;
  const ms = Date.parse(release.effectiveAtUtc);
  return Number.isFinite(ms) ? ms : null;
}

/** 日次刻印の盲検投影を始める最初の UTC 日（YYYY-MM-DD）。未発効なら null。 */
export function blindCommitFromDay(release: Integrity13Release | null = INTEGRITY_1_3_RELEASE): string | null {
  if (release === null) return null;
  return release.effectiveAtUtc.slice(0, 10);
}

export function anchorDayUsesBlindCommit(
  day: string,
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): boolean {
  const from = blindCommitFromDay(release);
  return from !== null && day >= from;
}

export function integrity13ActiveAt(
  at: Date,
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): boolean {
  const ms = integrity13EffectiveMs(release);
  return ms !== null && at.getTime() >= ms;
}

/**
 * 研究データセット・回帰 JSON に刻む版の基準時刻。main が 2026-11-30.1 を固定していたのと同じバイトにする。
 * Integrity 1.3 発効前の任意の時刻でよいが、凍結成果物の意味を固定するため 2026-12-04 末 UTC を使う。
 */
export const RESEARCH_DATASET_RULES_AT = new Date("2026-12-04T23:59:59.999Z");

export function rulesVersionAt(
  at: Date,
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): string {
  const t = at.getTime();
  if (!Number.isFinite(t)) throw new Error("rulesVersionAt: invalid Date");
  let version: string = BASE_RULES_ROW.version;
  for (const row of decisionRulesVersionSchedule(release)) {
    if (t >= Date.parse(row.effectiveAtUtc)) version = row.version;
  }
  return version;
}
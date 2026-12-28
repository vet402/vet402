// ============================================================
// 記録を切らさない購入の枠（coverage・2026-12-28）。refresh（l1-refresh.ts）と own_chain（l1-own-chain.ts）と同じ形の
// 純関数と定数。候補 SQL は l1-runner.ts の coverageTargetsSql、入口は /api/cron/l1-coverage（専用の回だけが使う）。
//
// 目的: 判定が読む購入の窓は 30 日（decision/rules.ts L1_WINDOW_DAYS）。届いた記録が窓から出る前に同じ出品を買い直す。
// refresh は host の最新の 1 行だけを見て、届いた日が古い順に買うので、窓を出た host が先に並び、窓の内の出品に届かない。
//
// 並び: expiring（残り 5 日以内の買い直し）→ asked（聞かれた host の未購入・旗が on の時だけ）→ popular（支払い元 5 人以上の未購入）。
//
// 守ること（お金）:
//  - 既定は無効。L1_COVERAGE_MAX_PER_DAY と L1_COVERAGE_MAX_USD_PER_DAY の両方が正の値のときだけ動く。壊れた値は 0（無効）。
//    環境変数では下の天井より上げられない。
//  - 払うのは既存の purchaseOne → reserveSpend だけ。日次の共有予算・売り手ごと・実績のない売り手・初回購入の枠・停止の印・
//    残高・lease をそのまま通る。ここの上限は、その内側のさらに狭い上限としてだけ効く。
//  - 聞かれた回数・支払い元の数は並びにだけ使い、額と件数の上限は登録ドメイン・受取先ごとに掛ける。
// ============================================================

/** 台帳の raw_response_meta.selection に残す印。 */
export const COVERAGE_SELECTION = "coverage" as const;

export type CoverageGroup = "expiring" | "asked" | "popular";
export const COVERAGE_GROUPS: readonly CoverageGroup[] = ["expiring", "asked", "popular"];

/** 判定の窓（rules.ts L1_WINDOW_DAYS と同じ値。tests/l1-coverage.test.ts が一致を固定する）。 */
export const COVERAGE_WINDOW_DAYS = 30;
/** 届いた記録が窓から出るまでの残りがこの日数以下になったら買い直す。 */
export const COVERAGE_LEAD_DAYS = 5;
/** 買い直しの重複の窓。最後の Base の試行からこの日数がたつまで買わない（30 − 5）。 */
export const COVERAGE_REBUY_MIN_AGE_DAYS = COVERAGE_WINDOW_DAYS - COVERAGE_LEAD_DAYS;
/** 支払いに進まなかった行（network が空）の後に待つ日数。買い直しは窓の内でもう 1 回試せる長さ。 */
export const COVERAGE_REBUY_EMPTY_NETWORK_DAYS = 2;
export const COVERAGE_NEW_EMPTY_NETWORK_DAYS = 6;

/** 1 件の上限（USDC 基本単位・0.05 USDC）。目録の額と 402 の額の両方に掛ける。 */
export const COVERAGE_MAX_PRICE_UNITS = 50_000n;
/** 1 UTC 日の天井（環境変数はこれより下げるだけ）。 */
export const COVERAGE_DAY_MAX_COUNT = 120;
export const COVERAGE_DAY_MAX_UNITS = 1_000_000n;
/** そのうち asked の分の天井。 */
export const COVERAGE_ASKED_DAY_MAX_UNITS = 500_000n;
/** 1 回の実行で払う件数の上限。 */
export const COVERAGE_MAX_PER_RUN = 30;
/** 1 回の実行で引く候補の数。署名の前に見送って行を残さない候補があっても、次の候補で件数を埋められるように多めに引く。 */
export const COVERAGE_CANDIDATES_PER_RUN = 90;

/** そのうち、まだ買ったことの無い出品の 1 UTC 日の件数。主な目的は買い直しで、初回購入の枠は普段の回と共有なので小さくする。 */
export const COVERAGE_FIRST_DAY_MAX_COUNT = 20;
/** 初回の候補は残りの件数のこの倍まで引く（署名の前に見送る候補で枠が埋まらないように）。 */
export const COVERAGE_FIRST_CANDIDATE_FACTOR = 3;

/**
 * 予約の 1 文の中で数える行（x402_l1_spend_pool_daily）。lease と台帳の読みの内側の二重の守り。
 * 日の行は UTC 日ごと。出品の行（coverageListingPool）は固定の日の 1 行で、同時の 2 つの予約のうち 1 つだけが取れる。
 */
export const COVERAGE_POOL_UNITS = "coverage";
export const COVERAGE_POOL_COUNT = "coverage_count";
export const COVERAGE_POOL_ASKED = "coverage_asked";
export const COVERAGE_POOL_FIRST = "coverage_first";
export const COVERAGE_LISTING_POOL_DAY = "2026-12-28";
export function coverageListingPool(endpointId: string): string {
  return `coverage:${endpointId}`;
}
/** 予約の文に渡す 1 日の上限。 */
export type CoverageDayCaps = { maxPerDay: number; maxUnitsPerDay: bigint; asked: boolean };

/** この枠の購入を売り手ごとに数える窓と、登録ドメイン・受取先ごとの上限。 */
export const COVERAGE_SELLER_WINDOW_DAYS = 30;
export const COVERAGE_SELLER_MAX_COUNT = 10;
export const COVERAGE_SELLER_MAX_UNITS = 250_000n;
/** 新しく買う分（asked・popular）の host ごとの上限（同じ窓）。 */
export const COVERAGE_NEW_MAX_PER_HOST = 5;

export const COVERAGE_POPULAR_MIN_PAYERS = 5;
export const COVERAGE_ASKED_LOOKBACK_DAYS = 14;
export const COVERAGE_ASKED_MIN_DAYS = 2;
/** 目録に載ってからこの日数がたつまで、聞かれた host として扱わない。 */
export const COVERAGE_ASKED_HOST_MIN_AGE_DAYS = 7;
export const COVERAGE_ASKED_CALLER_KINDS = ["other", "mcp"] as const;

export type CoverageLimits = { maxPerDay: number; maxUnitsPerDay: bigint; askedHosts: boolean };

function readCount(raw: string | undefined): number {
  const t = raw?.trim() ?? "";
  return /^[0-9]{1,6}$/.test(t) ? Math.min(Number(t), COVERAGE_DAY_MAX_COUNT) : 0;
}

function readUsdUnits(raw: string | undefined): bigint {
  const m = /^([0-9]{1,6})(?:\.([0-9]{1,6}))?$/.exec(raw?.trim() ?? "");
  if (!m) return 0n;
  const units = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
  return units < COVERAGE_DAY_MAX_UNITS ? units : COVERAGE_DAY_MAX_UNITS;
}

/** 環境変数から上限を読む。どちらかが 0・空・壊れた値なら null（枠は無効）。 */
export function coverageLimits(env: Record<string, string | undefined> = process.env): CoverageLimits | null {
  const maxPerDay = readCount(env.L1_COVERAGE_MAX_PER_DAY);
  const maxUnitsPerDay = readUsdUnits(env.L1_COVERAGE_MAX_USD_PER_DAY);
  if (maxPerDay <= 0 || maxUnitsPerDay <= 0n) return null;
  // host_lookup_daily を購入の選び方に使うのは、プライバシーの頁にその使い道を書いた後だけ。既定は読まない。
  return { maxPerDay, maxUnitsPerDay, askedHosts: env.L1_COVERAGE_ASKED_HOSTS?.trim() === "on" };
}

/** その UTC 日にこの枠で使った分（台帳から読む。途中で落ちた in_flight の行も入る）。 */
export type CoverageUsage = { paid: number; spentUnits: bigint; askedSpentUnits: bigint; firstCount: number };
export type CoverageRemaining = { count: number; units: bigint; askedUnits: bigint; firstCount: number };

export function coverageRemaining(limits: CoverageLimits, used: CoverageUsage): CoverageRemaining {
  const floor0 = (v: bigint): bigint => (v > 0n ? v : 0n);
  const units = floor0(limits.maxUnitsPerDay - floor0(used.spentUnits));
  const asked = limits.askedHosts ? floor0(COVERAGE_ASKED_DAY_MAX_UNITS - floor0(used.askedSpentUnits)) : 0n;
  return {
    count: Math.max(0, limits.maxPerDay - Math.max(0, used.paid)),
    units,
    askedUnits: asked < units ? asked : units,
    firstCount: Math.max(0, COVERAGE_FIRST_DAY_MAX_COUNT - Math.max(0, used.firstCount)),
  };
}

/** この候補に署名してよい額の上限。0 なら買わない。402 の額は purchaseOne が署名の前にこれと比べる。 */
export function coverageMaxUnits(group: CoverageGroup, left: CoverageRemaining): bigint {
  if (left.count <= 0) return 0n;
  const lane = group === "asked" ? left.askedUnits : left.units;
  return lane < COVERAGE_MAX_PRICE_UNITS ? lane : COVERAGE_MAX_PRICE_UNITS;
}

export type CoverageGateVerdict = "ok" | "closed" | "price_unknown" | "cap";

/** 402 を取りに行く前の関門。priceUnits は目録の宣言額（6 桁）。 */
export function coverageGate(input: {
  group: CoverageGroup | undefined;
  left: CoverageRemaining | null;
  priceUnits: bigint | null;
  /** まだ買ったことの無い出品か。 */
  first: boolean;
  closed: boolean;
}): CoverageGateVerdict {
  if (input.closed || input.left === null || input.group === undefined) return "closed";
  if (input.priceUnits === null || input.priceUnits <= 0n) return "price_unknown";
  if (input.first && input.left.firstCount <= 0) return "cap";
  return input.priceUnits > coverageMaxUnits(input.group, input.left) ? "cap" : "ok";
}

export function coverageGroupOf(v: unknown): CoverageGroup | undefined {
  return COVERAGE_GROUPS.find((g) => g === v);
}

/** cron の応答に載せる内訳（専用の回だけ。公開口には出さない）。 */
export type L1CoverageSummary = {
  /** 候補の読みが失敗したとき true（0 件と混ぜない）。 */
  readFailed: boolean;
  candidates: Record<CoverageGroup, number>;
  paid: number;
  spentUnits: string;
  capSkipped: number;
  usedTodayPaid: number;
  usedTodayUnits: string;
};

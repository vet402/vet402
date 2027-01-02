/** 1 回の L0 実行で、普通の列より前に置く件数の上限。 */
export const REPROBE_PRIORITY_LIMIT = 50;

/** 異議を優先するのは、受けてからこの日数以内だけ。 */
export const DISPUTE_PRIORITY_DAYS = 7;

/**
 * 最新プローブがこの分数より新しい出品は、優先の列に入れない（次の実行に回す）。
 * c1 と c2 が重なったとき、同じ出品を続けて測って短い失敗を 2 回書かないため。
 */
export const PRIORITY_MIN_PROBE_AGE_MINUTES = 60;

/** 優先分を測るあいだ取るリース（job_leases）。L0 の実行が重なっても優先分は 1 本だけ。 */
export const PRIORITY_LEASE_NAME = "l0-priority";
/** cron の maxDuration（300 秒）より少し長い。 */
export const PRIORITY_LEASE_TTL_SECONDS = 330;

/** 優先の組。小さい方が先。宣言ずれの公開 fail → 旧規則の公開 fail → 異議（残りの枠）。 */
export const PRIORITY_CLASS = { declarationDrift: 0, ruleChange: 1, dispute: 2 } as const;

/**
 * 目録から外れた（delisted）公開 fail の組（2026-12-21 DL1）。PRIORITY_CLASS のどの組よりも後で、残った枠だけを使う。
 * delisted は普通の列から外れるので、外れる前の 2 回の fail が BLOCK（l0_fail）のまま残り、売り手が直しても変わらなかった。
 */
export const DELISTED_FAIL_PRIORITY_CLASS = 3;

/** Protect seller terms: reprobe active listings whose latest L0 probe is older than this (S14 A2). */
export const PROTECT_TERMS_PRIORITY_CLASS = 4;
export const PROTECT_TERMS_STALE_PROBE_HOURS = 20;

/** 直近に届いた active の出品でプローブが古い組（l0-delivered-cadence.ts）。protect の後・残り枠のみ。 */
export const DELIVERED_CADENCE_PRIORITY_CLASS = 5;
/** delisted_at がこの日数以内の出品だけ測り直す。 */
export const DELISTED_FAIL_REPROBE_DAYS = 30;
/** delisted の公開 fail は、最新プローブからこの時間以上たったものだけ（1 出品 1 日 1 回まで）。 */
export const DELISTED_FAIL_MIN_PROBE_AGE_HOURS = 24;

/**
 * 優先は 1 登録ドメインこの件数まで（組をまたいで数える）。同じドメインは直列・1 秒間隔。
 * 優先の段の長さはランナーが L0_PROBE_PRIORITY_STAGE_MS（55 秒）で打ち切る（最後の開始はその線 − 1 件の
 * レーン保持 12 秒 = 要求の上限 10.5 秒＋行の DB 1.5 秒）。全部が上限まで掛かる日は、5 件目は次の回へ回る。
 */
export const PRIORITY_PER_DOMAIN = 5;

/**
 * 優先の候補を SQL から読む 1 頁の行数。登録ドメインの 5 件で落ちた分は次の頁で埋める
 * （1 つの登録ドメインが先頭を埋めても、他のドメインの公開 fail が 50 件に入る）。
 */
export const PRIORITY_PAGE_SIZE = 200;
/** 読む頁の上限（1 回の実行で最大 PRIORITY_PAGE_SIZE × これ行）。 */
export const PRIORITY_MAX_PAGES = 10;

/**
 * 優先の段の 1 件あたり、本文の読みまで含めた合計の上限。probeEndpoint 自身の 10 秒の中断に、
 * 中断が届くまでの 0.5 秒を足した値（中断が効く普通の場合は probeEndpoint の timeout 行が先に返る）。
 */
export const PRIORITY_REQUEST_TOTAL_MS = 10_500;

/**
 * 出品ごとのリース（job_leases の `l0:endpoint:<id>`）の期限。要求の上限（10 秒と本文）と行の書き込みより長く、
 * 落ちた実行のリースが長く残らない長さ。
 */
export const ENDPOINT_LEASE_TTL_SECONDS = 30;

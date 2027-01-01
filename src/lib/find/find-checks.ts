// 検索の候補を、check と同じ判定に通す（2026-12-28）。薦めた相手を check が BLOCK と答える食い違いを無くす。
// 入口: checkFindRows（本番の読み手）、pickChecked。
//
// 判定の近似は作らない。GET /api/v1/check?url=&method=&network= と同じ順で、同じ関数を呼ぶ:
//   resolveForRoute（URL・method・網 → 出品）→ decide（5 分のキャッシュも共通）→ 手動の名簿（当たれば decide をやり直す）
//   → Protect の加味（check-protect.ts。スイッチが入っている時だけ効く）。
// 先に limit の数だけ読み、全部 ALLOW ならそこで終わる。違う物があれば予備を足す。上位に BLOCK があって入れ替わった時だけ、続けて読む（予備の後に 2 回まで）。同じ受取先の名簿は 1 回だけ引く。
// 同じ出品を同時に判定している要求は、1 回の読みを分け合う。読みには上限時間があり、読めなければ候補を出さない。
import { type Others30d } from "@/lib/answer-summary/others";
import { othersForPublic } from "@/lib/decision/per-listing-settlement-public";
import { sharedListingPayeeOf } from "@/lib/decision/shared-listing-payee";
import { decide, type DecisionResult } from "@/lib/decision/decide";
import { withProtectEvidence } from "@/lib/decision/check-protect";
import { applyManualListAfterCache, decidePayerWithManualList, listWalletsForCatalogSeller, ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { withNetworkCap } from "@/lib/answer-summary/network-cap";
import { recordNetworkOf, scopeToNetwork } from "@/lib/decision/network-terms";
import type { SellerFacts } from "@/lib/decision/types";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { resolveForRoute, type EndpointRef } from "@/lib/resolve/lookup";
import type { FindListing } from "@/lib/find/reads";

/** BLOCK を外しても limit の数を返せるように、余分に判定する候補の数。 */
export const FIND_CHECK_SPARE = 3;
const MAX_ROUNDS = 3;
const NEXT_NAMED = 2;

/** others は判定の facts から写した値で、check の欄には出さない（shownCheck が外す）。 */
export type FindCheck = {
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  reason_codes: string[];
  checked_at: string | null;
  others?: Others30d | null;
  newest_delivery_network?: string | null;
  not_in_catalog?: boolean;
  pay_to_flags?: readonly unknown[];
  full_url_needed?: boolean;
};

/** 戻る条件の照合だけが読む欄。答えには出さない。 */
type InnerCheckField = "others" | "not_in_catalog" | "pay_to_flags" | "full_url_needed";
/** 行に載せる check の欄。 */
export const shownCheck = ({ others: _o, not_in_catalog: _n, pay_to_flags: _p, full_url_needed: _f, ...check }: FindCheck): Omit<FindCheck, InnerCheckField> => check;
/** 有料の find の形は変えない（網の欄を出さない）。 */
export const paidShownCheck = ({ newest_delivery_network: _network, ...check }: FindCheck) => shownCheck(check);
/** 行に載せる、ほかの財布の数。無料の答えだけ。 */
export const shownOthers = (c: FindCheck | undefined): { others_30d?: Others30d } => (c?.others ? { others_30d: c.others } : {});
type Row = Pick<FindListing, "observatoryId" | "url" | "method" | "network">;
/** 出品の id → check の答え。payNetwork は、呼び手が払うと名指しした網（pay_network）。 */
export type FindRowsChecker = (rows: readonly Row[], payNetwork?: string | null) => Promise<Map<string, FindCheck>>;

const NO_ANSWER: FindCheck = { recommendation: null, reason_codes: [], checked_at: null };

/** 判定が読めなかった。候補は出さない（見ていない判定を ALLOW のように見せない）。 */
export class FindCheckUnreadableError extends Error {
  constructor() {
    super("find_check_unreadable");
    this.name = "FindCheckUnreadableError";
  }
}
export const FIND_CHECK_UNREADABLE = {
  error: "temporarily_unavailable",
  reason: "check_unreadable",
  message: "vet402 could not read its check verdict for the sellers it found, so it lists none of them. Retry in 30 seconds.",
} as const;

/** 1 つの答えのための判定の読み、全部での上限。 */
export const CHECK_DEADLINE_MS = 10_000;

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("find_check_timeout")), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** 判定の読みを上限時間の中で終える。切れた時も失敗した時も FindCheckUnreadableError。 */
export async function readChecks<T>(read: () => Promise<T>, ms: number = CHECK_DEADLINE_MS): Promise<T> {
  try {
    return await within(ms, read());
  } catch (error) {
    logServerErrorSafe("find_checks", error);
    throw new FindCheckUnreadableError();
  }
}

/**
 * 今読んでいる途中の判定。鍵は出品・URL・method・網だけ（呼び手の鍵や名簿は判定の入力に入らない）。
 * 終わったら消す。答えは残さない（5 分のキャッシュは decide の側）。待った読みが失敗したら、その失敗は使わず 1 回だけ読み直す。
 */
const inFlight = new Map<string, Promise<FindCheck>>();
export async function shareRead(key: string, read: () => Promise<FindCheck>, ms: number = CHECK_DEADLINE_MS, retry = true): Promise<FindCheck> {
  const running = inFlight.get(key);
  if (running) {
    try {
      return await running;
    } catch (error) {
      if (!retry) throw error;
      return shareRead(key, read, ms, false);
    }
  }
  const started: Promise<FindCheck> = within(ms, read()).finally(() => inFlight.delete(key));
  inFlight.set(key, started);
  return started;
}

const answerOf = (d: DecisionResult): FindCheck => ({
  recommendation: d.recommendation,
  newest_delivery_network: recordNetworkOf(d),
  reason_codes: [...d.reason_codes],
  checked_at: d.scoredAt,
  others: othersForPublic(d.facts, sharedListingPayeeOf(d)),
});

/** 行の掲載の判定を残す時。BLOCK は払う網の答えに関わらず残し（行ごと外れる）、WARN は払う網の ALLOW で上げない。 */
const holdsRow = (own: FindCheck, there: FindCheck): boolean =>
  own.recommendation === "BLOCK" || (own.recommendation === "WARN" && there.recommendation === "ALLOW");

/** 読めない時は投げる（判定を見ていない相手を、見たように薦めない）。 */
export const checkFindRows: FindRowsChecker = async (rows, payNetwork = null) => {
  const session = new ManualListLookupSession();
  const decideListing = (observatoryId: string, payeeId: string | null) =>
    decidePayerWithManualList(
      decide,
      { role: "payer", observatoryId, callerMaterial: null, skipScore: true },
      { apiKeyId: undefined, resource: { payee_id: payeeId }, session },
    );
  const answers = await Promise.all(
    rows.map(async (row): Promise<[string, FindCheck]> => [row.observatoryId, await shareRead(JSON.stringify([row.observatoryId, row.url, row.method ?? null, row.network ?? null, payNetwork]), async () => {
      // 行の id の判定は、URL の解決と並べて先に読む。check が選ぶ出品が別の id の時だけ、その id で読み直す。
      const listed = (network: string | undefined) =>
        resolveForRoute(row.url, { ...(row.method ? { method: row.method.toUpperCase() } : {}), ...(network ? { network } : {}), skipDomainEndpointsOnResourceHit: true });
      const paysElsewhere = payNetwork !== null && canonicalNetworkId(row.network ?? "") !== payNetwork;
      const [{ result }, ofRow, onPayNetwork] = await Promise.all([listed(row.network ?? undefined), decideListing(row.observatoryId, null), paysElsewhere ? listed(payNetwork) : null]);
      // 別の網で払う行の掲載の判定には、払う網の上限を掛けない（その網の答えは there が持つ）。
      const own = result.resource ? await answerFor(result.resource, paysElsewhere ? null : payNetwork) : NO_ANSWER;
      if (!onPayNetwork) return own;
      // 払う網を名指しした時は、check?network= と同じ答え。その網に掲載が無ければ、別の網の判定で埋めずに null（check の network_unmatched）。
      const asked = onPayNetwork.result.resource;
      const there = asked ? await answerFor(asked, payNetwork) : { ...own, recommendation: null, reason_codes: [] };
      return holdsRow(own, there) ? own : there;

      async function answerFor(resource: EndpointRef, named: string | null): Promise<FindCheck> {
        const id = resource.observatory_id;
        const decision = id === row.observatoryId ? ofRow : await decideListing(id, resource.payee_id);
        if (!decision) return NO_ANSWER;
        // check と同じ受取先の全部（カタログの受取先と pay_to_flags を含む）で、名簿をもう一度見る。
        const final = await applyManualListAfterCache(
          { decide, manualListSession: session },
          resource,
          { role: "payer", observatoryId: id, callerMaterial: null, skipScore: true, operatorBlacklist: true },
          decision,
          session,
          [],
          listWalletsForCatalogSeller(resource, decision, decision),
        );
        if (!final) return NO_ANSWER;
        const l1 = (final.facts as SellerFacts).l1;
        const adjusted = await withProtectEvidence({
          canonicalUrl: resource.canonical_url,
          recommendation: final.recommendation,
          reason_codes: final.reason_codes,
          delivery: { delivered: l1.n_delivered, paid_attempts: l1.n_attempts, result_unseen: final.l1_result_unseen ?? 0 },
        });
        const said = { ...answerOf(final), ...(adjusted ? { recommendation: adjusted.recommendation, reason_codes: adjusted.reason_codes } : {}) };
        const { recommendation, reason_codes } = withNetworkCap({ ...said, reasons: [] }, scopeToNetwork(final, named), named, final.scoredAt);
        return {
          ...said,
          recommendation,
          reason_codes,
          pay_to_flags: final.pay_to_flags ?? [],
          not_in_catalog: false,
          full_url_needed: false,
        };
      }
    })]),
  );
  return new Map(answers);
};

export type PickedRows = { rows: FindListing[]; checks: Map<string, FindCheck>; excludedBlock: number; notShown: { allow: number; warn: number; no_verdict: number }; /** BLOCK を外した順位に、載せた行のほかの売り手がまだあるか。 */ more: boolean; /** 載せなかった次の売り手の URL（2 件まで）。判定は付けない。BLOCK と分かった物は入れない。 */ next: string[] };
/** BLOCK の出品を除いた候補の順位。同じ URL は 1 行に畳むので、除いた後に付け直すと、別の method・網の健全な出品が代わりに出る。 */
export type RankWithout = (blocked: ReadonlySet<string>) => Promise<readonly FindListing[]> | readonly FindListing[];

/** 払う網を名指しした探し方。deliveredHere は、その網（と資産）で届いた記録のある行。takesInput は、頼んだ入力を取ると読める行。 */
export type PayPick = { network: string; deliveredHere: (row: FindListing) => boolean; takesInput: (row: FindListing) => boolean };

/**
 * 上位 cap 件が全部 BLOCK でなくなるまで（MAX_ROUNDS 回まで）判定し、ALLOW の後ろに WARN と答えの無い物を置く。判定していない行は返さない。
 * 払う網の名指しがある時は、その網で届いた行 → 頼んだ入力を取る行 → 判定の語、の順に並べる（別の網の配達しか無い行の判定は、その網では WARN なので）。
 */
export async function pickChecked(rankWithout: RankWithout, cap: number, check: FindRowsChecker, pay: PayPick | null = null): Promise<PickedRows> {
  const checks = new Map<string, FindCheck>();
  const blocked = new Set<string>();
  const allowed = (r: FindListing) => checks.get(r.observatoryId)?.recommendation === "ALLOW";
  const read = async (batch: readonly FindListing[]) => {
    const answers = await check(batch, pay?.network ?? null);
    for (const row of batch) {
      const answer = answers.get(row.observatoryId) ?? NO_ANSWER;
      checks.set(row.observatoryId, answer);
      if (answer.recommendation === "BLOCK") blocked.add(row.observatoryId);
    }
  };
  let ranked = await rankWithout(blocked);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const unread = (n: number) => ranked.slice(0, n).filter((r) => !checks.has(r.observatoryId));
    if (unread(cap).length === 0) break;
    const before = blocked.size;
    let batch = unread(cap + FIND_CHECK_SPARE);
    if (round === 0) {
      // 上位 cap 件が全部 ALLOW なら、予備の判定は返す行も順番も変えないので読まない。
      const top = batch.slice(0, cap);
      await read(top);
      if (top.every(allowed)) break;
      batch = batch.slice(cap);
    }
    if (batch.length > 0) await read(batch);
    if (blocked.size > before) ranked = await rankWithout(blocked);
  }
  const kept = ranked.filter((r) => checks.has(r.observatoryId));
  const place = (r: FindListing) => (pay && !pay.deliveredHere(r) ? 4 : 0) + (pay && !pay.takesInput(r) ? 2 : 0) + (allowed(r) ? 0 : 1);
  const ordered = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((n) => kept.filter((r) => place(r) === n));
  // 判定して BLOCK でなかったのに、件数の上限で載らなかった物。WARN が後ろに回って落ちた事も分かるように数える。
  const left = (want: FindCheck["recommendation"]) => ordered.slice(cap).filter((r) => checks.get(r.observatoryId)!.recommendation === want).length;
  const shown = new Set(ordered.slice(0, cap).map((r) => r.observatoryId));
  const next = ranked.filter((r) => !shown.has(r.observatoryId) && !blocked.has(r.observatoryId)).slice(0, NEXT_NAMED).map((r) => r.url);
  return { rows: ordered.slice(0, cap), checks, excludedBlock: blocked.size, notShown: { allow: left("ALLOW"), warn: left("WARN"), no_verdict: left(null) }, more: ranked.length > Math.min(ordered.length, cap), next };
}

/** 順位づけから受け取る件数。 */
export const checkedReadCap = (cap: number): number => cap + FIND_CHECK_SPARE;

export const withoutBlocked = (pool: readonly FindListing[], blocked: ReadonlySet<string>): FindListing[] =>
  blocked.size === 0 ? [...pool] : pool.filter((r) => !blocked.has(r.observatoryId));

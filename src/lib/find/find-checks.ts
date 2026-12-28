// 検索の候補を、check と同じ判定に通す（2026-12-28）。薦めた相手を check が BLOCK と答える食い違いを無くす。
// 入口: checkFindRows（本番の読み手）、pickChecked。
//
// 判定の近似は作らない。GET /api/v1/check?url=&method=&network= と同じ順で、同じ関数を呼ぶ:
//   resolveForRoute（URL・method・網 → 出品）→ decide（5 分のキャッシュも共通）→ 手動の名簿（当たれば decide をやり直す）。
// 読むのは limit の数＋予備だけ。上位に BLOCK があって入れ替わった時だけ、続けて読む（全部で 3 回まで）。同じ受取先の名簿は 1 回だけ引く。
import { decide, type DecisionResult } from "@/lib/decision/decide";
import { applyManualListAfterCache, decidePayerWithManualList, listWalletsForCatalogSeller, ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { resolveForRoute } from "@/lib/resolve/lookup";
import type { FindListing } from "@/lib/find/reads";

/** BLOCK を外しても limit の数を返せるように、余分に判定する候補の数。 */
export const FIND_CHECK_SPARE = 3;
const MAX_ROUNDS = 3;

export type FindCheck = { recommendation: "ALLOW" | "WARN" | "BLOCK" | null; reason_codes: string[]; checked_at: string | null };
type Row = Pick<FindListing, "observatoryId" | "url" | "method" | "network">;
/** 出品の id → check の答え。 */
export type FindRowsChecker = (rows: readonly Row[]) => Promise<Map<string, FindCheck>>;

const NO_ANSWER: FindCheck = { recommendation: null, reason_codes: [], checked_at: null };
const answerOf = (d: DecisionResult): FindCheck => ({ recommendation: d.recommendation, reason_codes: [...d.reason_codes], checked_at: d.scoredAt });

/** 読めない時は投げる（判定を見ていない相手を、見たように薦めない）。 */
export const checkFindRows: FindRowsChecker = async (rows) => {
  const session = new ManualListLookupSession();
  const decideListing = (observatoryId: string, payeeId: string | null) =>
    decidePayerWithManualList(
      decide,
      { role: "payer", observatoryId, callerMaterial: null, skipScore: true },
      { apiKeyId: undefined, resource: { payee_id: payeeId }, session },
    );
  const answers = await Promise.all(
    rows.map(async (row): Promise<[string, FindCheck]> => {
      // 行の id の判定は、URL の解決と並べて先に読む。check が選ぶ出品が別の id の時だけ、その id で読み直す。
      const [{ result }, ofRow] = await Promise.all([
        resolveForRoute(row.url, {
          ...(row.method ? { method: row.method.toUpperCase() } : {}),
          ...(row.network ? { network: row.network } : {}),
          skipDomainEndpointsOnResourceHit: true,
        }),
        decideListing(row.observatoryId, null),
      ]);
      const resource = result.resource;
      if (!resource) return [row.observatoryId, NO_ANSWER];
      const id = resource.observatory_id;
      const decision = id === row.observatoryId ? ofRow : await decideListing(id, resource.payee_id);
      if (!decision) return [row.observatoryId, NO_ANSWER];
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
      return [row.observatoryId, final ? answerOf(final) : NO_ANSWER];
    }),
  );
  return new Map(answers);
};

export type PickedRows = { rows: FindListing[]; checks: Map<string, FindCheck>; excludedBlock: number };
/** BLOCK の出品を除いた候補の順位。同じ URL は 1 行に畳むので、除いた後に付け直すと、別の method・網の健全な出品が代わりに出る。 */
export type RankWithout = (blocked: ReadonlySet<string>) => Promise<readonly FindListing[]> | readonly FindListing[];

/** 上位 cap 件が全部 BLOCK でなくなるまで（MAX_ROUNDS 回まで）判定し、ALLOW の後ろに WARN と答えの無い物を置く。判定していない行は返さない。 */
export async function pickChecked(rankWithout: RankWithout, cap: number, check: FindRowsChecker): Promise<PickedRows> {
  const checks = new Map<string, FindCheck>();
  const blocked = new Set<string>();
  let ranked = await rankWithout(blocked);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const unread = (n: number) => ranked.slice(0, n).filter((r) => !checks.has(r.observatoryId));
    if (unread(cap).length === 0) break;
    const batch = unread(cap + FIND_CHECK_SPARE);
    const answers = await check(batch);
    const before = blocked.size;
    for (const row of batch) {
      const answer = answers.get(row.observatoryId) ?? NO_ANSWER;
      checks.set(row.observatoryId, answer);
      if (answer.recommendation === "BLOCK") blocked.add(row.observatoryId);
    }
    if (blocked.size > before) ranked = await rankWithout(blocked);
  }
  const kept = ranked.filter((r) => checks.has(r.observatoryId));
  const allowed = (r: FindListing) => checks.get(r.observatoryId)!.recommendation === "ALLOW";
  const rows = [...kept.filter(allowed), ...kept.filter((r) => !allowed(r))].slice(0, cap);
  return { rows, checks, excludedBlock: blocked.size };
}

/** 順位づけから受け取る件数。 */
export const checkedReadCap = (cap: number): number => cap + FIND_CHECK_SPARE;

export const withoutBlocked = (pool: readonly FindListing[], blocked: ReadonlySet<string>): FindListing[] =>
  blocked.size === 0 ? [...pool] : pool.filter((r) => !blocked.has(r.observatoryId));

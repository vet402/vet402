// ============================================================
// 網の指定が無い問いで、最後に買った網の、同じ URL の別の掲載が WARN・BLOCK の時（2026-12-30）。
// 入口: twinOfDecision。/decision と日次の判定が使う。check は兄弟の判定をもう持っているので twinHold を直に呼ぶ。
// ============================================================
import { decide as decideFn, type DecisionResult } from "@/lib/decision/decide";
import { decidePayerWithManualList, type ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { recordNetworkOf, twinHold, type TwinVerdict } from "@/lib/decision/network-terms";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { alternateEndpointRowsForResourceId } from "@/lib/resolve/lookup";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/** 最後に買った網が、この掲載の網（own）でない時だけ、DB と判定を読む。読めなければ null（判定の答えは落とさない）。 */
export async function twinOfDecision(
  resourceId: string,
  result: DecisionResult,
  ownNetwork: () => Promise<string | null>,
  lists: { apiKeyId?: string; session?: ManualListLookupSession } = {},
  decide: typeof decideFn = decideFn,
): Promise<{ own: string; twin: TwinVerdict } | null> {
  const newest = result.role === "payer" ? recordNetworkOf(result) : null;
  if (!newest) return null;
  try {
    const own = await ownNetwork();
    if (!own || canonicalNetworkId(own) === newest) return null;
    const rows = (await alternateEndpointRowsForResourceId(resourceId, result.subject?.observatory_id ?? "")).filter((r) => r.network && canonicalNetworkId(r.network) === newest);
    const twins = await Promise.all(
      rows.map(async (r) => ({ network: r.network, recommendation: (await decidePayerWithManualList(decide, { role: "payer", observatoryId: r.ref.observatory_id, callerMaterial: null, skipScore: true }, { apiKeyId: lists.apiKeyId, resource: r.ref, session: lists.session }))?.recommendation ?? null })),
    );
    const twin = twinHold(result, own, twins);
    return twin && { own, twin };
  } catch (error) {
    logServerErrorSafe("decision.twin", error);
    return null;
  }
}

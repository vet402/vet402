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

type Rows = Awaited<ReturnType<typeof alternateEndpointRowsForResourceId>>;

/**
 * 最後に買った網が、この掲載の網（own）でない時だけ、DB と判定を読む。読めなくても判定の答えは落とさず、
 * null（掲載が無い・ALLOW）と分けて UNREAD を返す。own が null なのは、この掲載の網も読めなかった時だけ。
 */
export async function twinOfDecision(
  resourceId: string,
  result: DecisionResult,
  ownNetwork: () => Promise<string | null>,
  lists: { apiKeyId?: string; session?: ManualListLookupSession } = {},
  decide: typeof decideFn = decideFn,
  siblings: (resourceId: string, observatoryId: string) => Promise<Rows> = alternateEndpointRowsForResourceId,
): Promise<{ own: string | null; twin: TwinVerdict } | null> {
  const newest = result.role === "payer" ? recordNetworkOf(result) : null;
  if (!newest) return null;
  const unread = (error: unknown): null => (logServerErrorSafe("decision.twin", error), null);
  let own: string | null;
  try {
    own = await ownNetwork();
  } catch (error) {
    unread(error);
    return { own: null, twin: { network: newest, recommendation: "UNREAD" } };
  }
  if (!own || canonicalNetworkId(own) === newest) return null;
  // 呼び手の resource_id は別名のことがある。他の出品は正規の id で引く。
  const rows = await siblings(result.subject?.id ?? resourceId, result.subject?.observatory_id ?? "").catch(unread);
  const twins = rows && await Promise.all(
    rows
      .filter((r) => r.network && canonicalNetworkId(r.network) === newest)
      .map(async (r) => {
        const said = await decidePayerWithManualList(decide, { role: "payer", observatoryId: r.ref.observatory_id, callerMaterial: null, skipScore: true }, { apiKeyId: lists.apiKeyId, resource: r.ref, session: lists.session }).catch(unread);
        return { network: r.network, recommendation: said?.recommendation ?? null };
      }),
  );
  const twin = twinHold(result, own, twins);
  return twin && { own, twin };
}

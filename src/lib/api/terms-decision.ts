// ============================================================
// check の答えから、offer と比べる記録（TermsDecision）を作る。presign・check/batch・MCP check_x402_seller で共有。
// 入口: termsDecisionForCheckOutput。mcp/tools.ts も読むので、ここから handler・cache・tools の実行時の import をしない（循環になる）。
// ============================================================
import type { CheckSellerCacheTiming } from "@/lib/api/check-seller-miss-timing";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import type { TermsDecision } from "../../../packages/sdk/src/terms-match";

/** verified_terms が無いときだけ facts.payees を読む（SDK はそのとき facts.payees で照合する）。 */
async function payeesFor(deps: CheckSellerDeps, url: string, method: string | null, network: string | undefined): Promise<string[]> {
  const opts = { ...(method ? { method } : {}), ...(network ? { network } : {}) };
  const resolved = deps.resolveForRoute
    ? (await deps.resolveForRoute(url, opts)).result
    : await deps.resolve(url, opts);
  if (!resolved.resource) return [];
  const decision = await deps.decide({
    role: "payer",
    observatoryId: resolved.resource.observatory_id,
    operatorBlacklist: false,
    callerMaterial: null,
    skipScore: true,
  });
  const facts = decision?.facts as { payees?: unknown } | undefined;
  return Array.isArray(facts?.payees) ? facts.payees.filter((p): p is string => typeof p === "string") : [];
}

async function catalogPayeesForTerms(
  deps: CheckSellerDeps,
  url: string,
  method: string | null,
  cacheTiming: CheckSellerCacheTiming,
  network: string | undefined,
): Promise<string[]> {
  if (cacheTiming.catalogPayees) return cacheTiming.catalogPayees;
  const t0 = performance.now();
  const payees = await payeesFor(deps, url, method, network);
  const miss = (cacheTiming.miss ??= {});
  miss.terms_payees = performance.now() - t0;
  return payees;
}

/** GET /api/v1/check の本文と同じ欄から、matchDeclaredPayTerms が読む decision を作る（batch と presign で共有）。 */
export async function termsDecisionForCheckOutput(
  deps: CheckSellerDeps,
  url: string,
  method: string | null,
  out: CheckSellerOutput,
  cacheTiming: CheckSellerCacheTiming = {},
  network?: string,
): Promise<(TermsDecision & { other_network_delivery?: unknown }) | null> {
  if (out.not_in_catalog) return null;
  const payees = out.verified_terms ? [] : await catalogPayeesForTerms(deps, url, method, cacheTiming, network);
  return {
    verified_terms: out.verified_terms,
    verified_pay_to_by_network: out.verified_pay_to_by_network,
    ...(out.other_network_delivery ? { other_network_delivery: out.other_network_delivery } : {}),
    facts: { payees },
  };
}

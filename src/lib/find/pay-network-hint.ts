// pay_network で候補が 0 件の時、ほかの網に届いた店がある事を 1 つの欄で伝える。店の URL と件数は出さない。入口: deliveredOnOtherNetworks。
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import type { JobRoles } from "@/lib/find/fit";
import { listingDetailsOrEmpty, type ListingDetailReader } from "@/lib/find/declared-schema-read";
import { readChecks, type FindRowsChecker } from "@/lib/find/find-checks";
import { namesSymbol } from "@/lib/find/price-symbols";
import { publicChainLabel } from "@/lib/observatory/chains";

export type DeliveredOnOtherNetwork = { network: string; network_name: string; job_symbols?: string[] };

/** 読む量の上限。合い方の良い順に見るので、外れた店の網が出ない事はあっても、無い網は出ない。 */
const LISTINGS_READ = 50;
const CHECKED_PER_NETWORK = 3;
const NETWORKS_CHECKED = 5;

/**
 * pool は、網で絞る前に読んだ掲載。欄を出すのは、その網で届いた記録があり、その網での check が ALLOW か WARN の店が在る時だけ。
 * 詳細か判定を読めなければ欄ごと出さない（読めなかった事を「無い」と言わない）。
 */
export async function deliveredOnOtherNetworks(input: {
  asked: string;
  pool: readonly FindListing[];
  job: JobRoles;
  details: ListingDetailReader | null;
  checker: FindRowsChecker | null;
}): Promise<{ other_networks?: DeliveredOnOtherNetwork[] }> {
  const { asked, pool, job, checker } = input;
  if (!checker) return {};
  const fit = rankFindAlternatives([...pool], null, LISTINGS_READ, job, null).alternatives;
  const details = await listingDetailsOrEmpty(input.details, fit.map((s) => s.observatoryId));
  if (!details) return {};
  const symbolsOf = (s: FindListing) => (job.symbols ?? []).filter((sym) => namesSymbol(s, sym));
  const byNetwork = new Map<string, FindListing[]>();
  for (const s of fit) {
    for (const [network, count] of Object.entries(details.get(s.observatoryId)?.deliveredByNetwork ?? {})) {
      if (network !== asked && count > 0) byNetwork.set(network, [...(byNetwork.get(network) ?? []), s]);
    }
  }
  const found = [...byNetwork]
    .slice(0, NETWORKS_CHECKED)
    .map(([network, rows]) => ({ network, rows: [...rows].sort((a, b) => symbolsOf(b).length - symbolsOf(a).length).slice(0, CHECKED_PER_NETWORK) }));
  if (found.length === 0) return {};
  try {
    const checks = await readChecks(() => Promise.all(found.map(({ network, rows }) => checker(rows, network))));
    const open = found.flatMap(({ network, rows }, i) => {
      const passed = rows.filter((s) => ["ALLOW", "WARN"].includes(checks[i]!.get(s.observatoryId)?.recommendation ?? ""));
      if (passed.length === 0) return [];
      const symbols = [...new Set(passed.flatMap(symbolsOf))].sort();
      return [{ network, network_name: publicChainLabel(network), ...(symbols.length > 0 ? { job_symbols: symbols } : {}) }];
    });
    return open.length > 0 ? { other_networks: open } : {};
  } catch {
    return {}; // readChecks が記録を残している
  }
}

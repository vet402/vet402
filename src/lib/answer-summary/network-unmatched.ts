// ============================================================
// 聞かれた網の掲載が無い時（network_unmatched）に、同じ答えの中にある事実を先頭で言う（2026-12-29）。
// 使う口: 無料の GET /api/v1/check・decision?url= と MCP check_x402_seller。
// 入口: networkUnmatchedText（answer と next）・withNetworkUnmatchedNext（next_action）。
//
//   - recommendation は null のまま。届いた購入は 1 回の事実で、この網の判定ではない。
//   - 別の網の掲載は BLOCK だけを言う。ALLOW と WARN は言わない（その網の答えと読み違えるため）。
//   - 届いた購入は delivered_on_network の値だけを使う（公開の購入だけを読む欄）。
// ============================================================
import { networkText } from "@/lib/resolve/related-listings";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

export type NetworkUnmatchedInput = {
  network_unmatched?: boolean;
  delivered_on_network?: CheckSellerOutput["delivered_on_network"];
  same_resource_listings?: readonly { network: string | null; recommendation: string | null; record_url: string }[];
};

const ADDRESS_RE = /^[A-Za-z0-9:._-]{1,128}$/;
const STOP = "Do not pay before your user decides.";

/** 言う事が無ければ null（掲載が無いだけの、これまでの文のまま）。network は呼び手が名指しした網。 */
export function networkUnmatchedText(input: NetworkUnmatchedInput, network: string | undefined): { answer: string; next: string } | null {
  if (input.network_unmatched !== true) return null;
  const blocked = (input.same_resource_listings ?? []).filter((r) => r.recommendation === "BLOCK");
  const row = input.delivered_on_network;
  const delivered = row && "delivered_date" in row ? row : null;
  if (blocked.length === 0 && !delivered) return null;

  const asked = networkText(network ?? null) ?? "the network you named";
  const names = [...new Set(blocked.map((r) => networkText(r.network) ?? "another network"))].join(" and ");
  const payee = delivered && ADDRESS_RE.test(delivered.pay_to) ? delivered.pay_to : null;
  const answer = [
    ...(names ? [`${STOP} On ${names} this URL is BLOCK.`] : []),
    `No verdict for ${asked} yet.`,
    ...(delivered ? [`vet402 paid this URL there on ${delivered.delivered_date} and content came back${payee ? `, to payee ${payee}` : ""}${delivered.amount ? ` for ${delivered.amount}` : ""}.`] : []),
  ].join(" ");
  const compare = delivered
    ? `This is one past purchase and no verdict. Compare the payTo of the 402 you hold now with ${payee ? "that payee" : "delivered_on_network.pay_to"}, and its amount with ${delivered.amount ? `${delivered.amount} and ` : delivered.explorer_url ? "that transaction (delivered_on_network.explorer_url) and " : ""}your own limit. If payTo differs, do not pay. If it is the same, ask your user before you pay.`
    : null;
  const next = names ? [`${STOP} vet402 answers BLOCK for this URL on ${names}: ${blocked[0]!.record_url}`, ...(compare ? [compare] : [])].join(" ") : compare!;
  return { answer, next };
}

/** 文字の next_action を summary.next と同じ文にする。記録が無い売り手の文は、記録がある時に合わない。 */
export function withNetworkUnmatchedNext<T extends object>(out: T, network: string | undefined): T {
  const said = networkUnmatchedText(out as NetworkUnmatchedInput, network);
  const { next_action } = out as { next_action?: unknown };
  return said && (typeof next_action === "string" || next_action === null) ? { ...out, next_action: said.next } : out;
}

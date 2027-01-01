// ============================================================
// 網（または出品の id）を指定した問いに、その網の購入の条件だけを渡す（2026-12-30）。
// 入口: scopeToNetwork、networkTermsOf、recordNetworkOf、evidenceAgeOnNetwork、OtherNetworkDelivery。
//
// 1 つの 402 が 2 つの網を出す時、片方の掲載の行に、もう片方の網の購入が付いている事がある。判定はどちらの配達も
// 証拠に数える（規則 2026-12-25.1）。verified_terms は「合うべき条件」なので、聞かれた網と違う網の物を出すと、
// 呼び手は違う受取先と資産を正しいと読む。判定の値はここでは変えない。
//   - 最新の配達が聞かれた網の物なら、何も変えない。
//   - 違えば、verified_terms は聞かれた網の最後の配達。無い時と 30 日より古い時は null。
//   - 別の網の配達は other_network_delivery に、網の名前と日付だけで分けて出す（受取先・資産・額は書かない）。
// ============================================================
import type { DecisionResult } from "@/lib/decision/decide";
import type { VerifiedTerms } from "@/lib/decision/types";
import { canonicalNetworkId, publicChainLabel } from "@/lib/observatory/chains";

/** 網ごとの、最後に届いた購入。新しい順。terms の null は、届いていても条件を出さない網（XRPL など）。 */
export type NetworkTerms = { network: string; delivered_at: string; observatory_id: string; terms: VerifiedTerms | null };

export type OtherNetworkDelivery = {
  network: string;
  network_name: string;
  delivered_at: string;
  /** その購入の行が付いている掲載の頁。前の形で保存した判定からは分からないので null。 */
  record_url: string | null;
  /** 聞かれた網の側の事実と、別の網の事実。答えの要約も同じ文を使う。 */
  note: string;
};

/** deliveredHere は、聞かれた網で 30 日の中に届いているか（条件を出さない網でも true）。網ごとの購入が読めない答えでは null（無いとは言えない）。 */
export type NetworkScope = { terms: VerifiedTerms | null; other: OtherNetworkDelivery | null; deliveredHere: boolean | null };

/** 聞かれた網の最後の配達を条件として使う日数。判定の窓と同じ。 */
export const NETWORK_TERMS_MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;

/** SQL の行（網の綴りごとの最新、新しい順）を、網ごとに 1 つへ。 */
export function networkTermsOf(
  rows: readonly Record<string, unknown>[],
  read: (row: Record<string, unknown>) => { terms: VerifiedTerms | null; at: string | null },
): NetworkTerms[] {
  const out: NetworkTerms[] = [];
  for (const row of rows) {
    const { terms, at } = read(row);
    if (typeof row.network !== "string" || !at) continue;
    const network = canonicalNetworkId(row.network);
    if (!out.some((r) => r.network === network)) out.push({ network, delivered_at: at, observatory_id: String(row.endpoint_id), terms });
  }
  return out;
}

const day = (iso: string) => iso.slice(0, 10);

/** 同じ受取先か（0x は大文字と小文字を同じに読む）。 */
const samePayee = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && (/^0x/i.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);

type Scoped = Pick<DecisionResult, "verified_terms" | "terms_by_network" | "scoredAt" | "catalog_pay_to">;

const UNREAD_PURCHASES = "vet402 could not read its purchases on ";
/** 聞かれた網の購入を読めなかった答えか。「届いた購入が無い」とは言えない。 */
export function purchasesUnread(other: unknown): boolean {
  const note = (other as { note?: unknown } | null | undefined)?.note;
  return typeof note === "string" && note.startsWith(UNREAD_PURCHASES);
}

/** 最後に買った網の、同じ URL の別の掲載の判定。ALLOW でない物だけ。UNREAD は、読み取りか判定が落ちて分からない時（掲載が無いのとは別）。 */
export type TwinVerdict = { network: string; recommendation: "WARN" | "BLOCK" | "UNREAD" };

/** 別の網の掲載の判定が分からない時の文。check・decision・presign が同じ文を使う。 */
export const unreadTwinText = (network: string): string =>
  `vet402 could not read its verdict for this URL on ${publicChainLabel(network)}. Ask the person before paying on ${publicChainLabel(network)}.`;

const twinText = (twin: TwinVerdict): string => {
  if (twin.recommendation === "UNREAD") return unreadTwinText(twin.network);
  const there = publicChainLabel(twin.network);
  return `vet402 answers ${twin.recommendation} for this URL on ${there}. ${twin.recommendation === "BLOCK" ? "Do not pay" : "Ask the person before paying"} on ${there}.`;
};

/** 「読めなかった」と書いた後で、その網の判定を読めた時の note。ALLOW なら文を外し、WARN・BLOCK ならその語に直す。 */
export const rereadTwinNote = (note: string, network: string, said: string | null | undefined): string => {
  const unread = ` ${unreadTwinText(network)}`;
  if (!said || !note.endsWith(unread)) return note;
  return note.slice(0, -unread.length) + (said === "WARN" || said === "BLOCK" ? ` ${twinText({ network, recommendation: said })}` : "");
};

/** 別の網の掲載の判定の文（note の末尾）だけを取り出す。無ければ空。 */
export const twinSentence = (note: string): string => / vet402 (?:answers (?:WARN|BLOCK)|could not read its verdict) for this URL on .+$/.exec(note)?.[0] ?? "";

/**
 * 網の指定が無い問いで、最後に買った網（own でない網）の、同じ URL の掲載が ALLOW でない時、その判定。無ければ null。
 * この時、答えの条件はその網の物でなく own の物にする（この掲載の ALLOW を、別の掲載の網の支払いに使わせない）。
 * twins の null は、掲載の一覧を読めなかった時。一覧にある掲載の判定が null の時と同じく UNREAD を返し、「無い」と混ぜない。
 */
export function twinHold(
  d: Pick<DecisionResult, "verified_terms" | "terms_by_network">,
  own: string | null | undefined,
  twins: readonly { network: string | null; recommendation: string | null }[] | null,
): TwinVerdict | null {
  const newest = recordNetworkOf(d);
  if (!own || !newest || canonicalNetworkId(own) === newest) return null;
  if (twins === null) return { network: newest, recommendation: "UNREAD" };
  const said = twins.filter((t) => t.network && canonicalNetworkId(t.network) === newest).map((t) => t.recommendation);
  const recommendation = said.includes("BLOCK") ? "BLOCK" : said.includes("WARN") ? "WARN" : said.includes(null) ? "UNREAD" : null;
  return recommendation && { network: newest, recommendation };
}

function otherOf(newest: { network: string; delivered_at: string; observatory_id: string | null }, mine: string, theirs: string, twin: TwinVerdict | null): OtherNetworkDelivery {
  return {
    network: newest.network,
    network_name: publicChainLabel(newest.network),
    delivered_at: newest.delivered_at,
    record_url: newest.observatory_id ? `https://vet402.com/observatory/e/${newest.observatory_id}` : null,
    note: `${mine} ${theirs}${twin ? ` ${twinText(twin)}` : ""}`,
  };
}

export function scopeToNetwork(d: Scoped, asked: string | null | undefined, twin: TwinVerdict | null = null): NetworkScope {
  const vt = d.verified_terms;
  const net = asked ? canonicalNetworkId(asked) : "";
  if (!net && !twin) return { terms: vt, other: null, deliveredHere: true };
  const rows = d.terms_by_network;
  const newest = rows?.[0] ?? (vt ? { network: canonicalNetworkId(vt.network), delivered_at: vt.verified_at, observatory_id: null, terms: vt } : null);
  if (!newest) return { terms: null, other: null, deliveredHere: false };
  // この掲載の網も読めなかった時（twin だけある）。どの網の条件とも言えないので、条件は出さない。
  if (!net) return { terms: null, deliveredHere: null, other: otherOf(newest, "vet402 could not read the network of this listing.", `Its last delivered purchase was on ${publicChainLabel(newest.network)} on ${day(newest.delivered_at)}.`, twin) };
  if (newest.network === net) return { terms: vt && canonicalNetworkId(vt.network) === net ? vt : null, other: null, deliveredHere: true };

  const own = rows?.find((r) => r.network === net) ?? null;
  const fresh = own !== null && Date.parse(d.scoredAt) - Date.parse(own.delivered_at) <= NETWORK_TERMS_MAX_AGE_DAYS * DAY_MS;
  const terms = fresh ? own.terms : null;
  const [here, there] = [publicChainLabel(net), publicChainLabel(newest.network)];
  const mine = !rows
    ? `${UNREAD_PURCHASES}${here} for this answer.`
    : !own
      ? `vet402 has no delivered purchase of this listing on ${here}.`
      : !fresh
        ? `Its last delivered purchase on ${here} was on ${day(own.delivered_at)}, more than ${NETWORK_TERMS_MAX_AGE_DAYS} days before this answer.`
        : `Its last delivered purchase on ${here} was on ${day(own.delivered_at)}.`;
  const theirs = terms === null && samePayee(d.catalog_pay_to, newest.terms?.pay_to)
    ? `The same recipient delivered on ${there} on ${day(newest.delivered_at)}.`
    : `${own ? "A newer one" : "Its last delivered purchase"} was on ${there} on ${day(newest.delivered_at)}.`;
  return { terms, deliveredHere: rows ? fresh : null, other: otherOf(newest, mine, theirs, twin) };
}

/** 届いた受取先が、今の 402 の関門を通る条件に無い事を言う note の句。withNetworkCap が理由の文を選ぶ時も、これで見分ける。 */
const RECIPIENT_NOT_NAMED = "to a recipient that is not in the USDC payments its 402 offers and vet402 can test on ";
export const recipientNotNamed = (other: OtherNetworkDelivery): boolean => other.note?.includes(RECIPIENT_NOT_NAMED) === true;

/**
 * 掲載の行が無い網を、別の網の掲載の 402 が受け付けている時の scope（規則 2027-01-05.1）。declared は、その 402 の、関門を通る条件の受取先（declaredPayTosFor）。
 * その網の配達を読めない時と、届いた購入の受取先が declared に無い時は、その網で届いたとは言わない（withNetworkCap が ALLOW を WARN に下げる）。
 */
export function scopeOnDeclared(scope: NetworkScope, declared: readonly string[]): NetworkScope {
  if (scope.deliveredHere === null) return { ...scope, terms: null, deliveredHere: false };
  const vt = scope.terms;
  if (!vt || declared.some((d) => samePayee(d, vt.pay_to))) return scope;
  const network = canonicalNetworkId(vt.network);
  const name = publicChainLabel(network);
  return {
    terms: null,
    deliveredHere: false,
    other: {
      network,
      network_name: name,
      delivered_at: vt.verified_at,
      record_url: null,
      note: `Its last delivered purchase on ${name} was on ${day(vt.verified_at)}, ${RECIPIENT_NOT_NAMED}${name}.`,
    },
  };
}

/** 判定が読んだ最後の配達の網。検索の行が、判定の隣に出す。 */
export function recordNetworkOf(d: Pick<DecisionResult, "verified_terms" | "terms_by_network">): string | null {
  return d.terms_by_network?.[0]?.network ?? (d.verified_terms ? canonicalNetworkId(d.verified_terms.network) : null);
}

/** 鮮度の文に、その配達の網を足す。日付は判定の根拠なので変えない。 */
export function evidenceAgeOnNetwork<T extends { text: string } | null>(age: T, other: OtherNetworkDelivery | null): T {
  return age && other ? { ...age, text: `${age.text} That paid test was on ${other.network_name}.` } : age;
}

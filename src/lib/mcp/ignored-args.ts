// ============================================================
// 道具が使わなかった引数（2026-12-28 F01・F04）。
// 入口: ignoredArguments（名前と、近い正しい名前）、limitsPayment（お金の上限・網・受取先・資産のつもりか）、ignoredNote（1 文）。
// zod は知らない引数を黙って捨てる。`chain: "solana"` や `max_usd: 0.005` を付けた呼び手は、絞られた答えだと思って払いうるので、
// 答えの先頭で「使わなかった」と言う。値は写さない。名前も、英数字の短い物だけを写す。
// ============================================================

export type IgnoredArgument = { name: string; did_you_mean: string | null };

export const IGNORED_MAX = 8;
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,40}$/;

/** 正しい名前 → よくある別名（小文字・記号なし）。 */
const ALIASES: Record<string, readonly string[]> = {
  network: ["chain", "chainid", "chainname", "blockchain", "net", "rail"],
  pay_network: ["network", "chain", "chainid", "blockchain"],
  pay_asset: ["asset", "token", "currency", "coin"],
  chain: ["network", "chainid", "blockchain"],
  url: ["uri", "link", "endpoint", "resource", "resourceurl", "seller", "sellerurl", "site", "repo", "repository", "repourl", "host"],
  query: ["q", "search", "searchquery", "keyword", "keywords", "term", "terms", "task", "topic", "text", "use", "need"],
  limit: ["count", "n", "top", "maxresults", "numresults", "pagesize", "perpage"],
  method: ["httpmethod", "verb"],
  transaction: ["tx", "txhash", "hash", "txid", "transactionhash", "transactionid"],
  pay_to: ["recipient", "receiver", "payee", "to", "payeeaddress", "paytoaddress"],
  asset: ["token", "currency", "coin", "tokenaddress"],
  amount: ["price", "amountatomic", "maxamountrequired", "value"],
  max_amount_usd: ["maxusd", "maxprice", "maxpriceusd", "maxamount", "maxspend", "maxcost", "budget", "budgetusd", "limitusd", "spendlimit", "limit", "cap", "ceiling", "amountusd", "usd"],
  max_usd: [
    "maxamountusd", "maxprice", "maxpriceusd", "maxusdprice", "maxpricepercall", "maxusdpercall", "pricemax", "pricelimit", "maxamount", "maxspend", "maxcost", "maxcostusd",
    "budget", "budgetusd", "limitusd", "spendlimit", "cap", "ceiling", "price", "priceusd", "amountusd", "usd",
  ],
  amount_usd: ["amount", "usd", "price", "priceusd"],
  payer: ["from", "wallet", "payeraddress", "sender", "walletaddress"],
  address: ["wallet", "walletaddress", "account", "payer", "owner"],
  agentId: ["agent", "tokenid", "id"],
  agent: ["agentid", "tokenid", "account", "id"],
  feedbackIndex: ["index", "feedback", "feedbackid"],
  client: ["clientaddress", "reviewer"],
  payment_response: ["paymentresponseheader", "header", "receipt", "response"],
  purchase_id: ["id", "purchase"],
  id: ["approvalid", "requestid"],
  retrieval_token: ["token", "retrieval"],
  ref: ["branch", "commit", "tag", "sha"],
  path: ["folder", "dir", "directory", "subdir"],
  agent_purpose: ["purpose", "reason", "note", "memo"],
};

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** 編集距離（短い名前どうしだけに使う）。 */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length]!;
}

function meantBy(name: string, allowed: readonly string[], sent: ReadonlySet<string>): string | null {
  const free = allowed.filter((k) => !sent.has(k));
  const p = plain(name);
  if (p === "") return null;
  return (
    free.find((k) => plain(k) === p) ??
    free.find((k) => ALIASES[k]?.includes(p)) ??
    (p.length >= 4 && p.length <= 40 ? free.find((k) => plain(k).length >= 4 && editDistance(plain(k), p) <= 2) : undefined) ??
    null
  );
}

/** 送られた引数のうち、道具が持たない物。順は送られた順。 */
export function ignoredArguments(sent: unknown, allowed: readonly string[]): IgnoredArgument[] {
  if (typeof sent !== "object" || sent === null || Array.isArray(sent)) return [];
  const names = Object.keys(sent);
  const known = new Set(names.filter((n) => allowed.includes(n)));
  return names
    .filter((n) => !allowed.includes(n))
    .map((n) => ({ name: SAFE_NAME.test(n) ? n : "(unreadable name)", did_you_mean: SAFE_NAME.test(n) ? meantBy(n, allowed, known) : null }));
}

const LIMIT_WORDS =
  /chain|network|rail|budget|price|cost|spend|usd|amount|recipient|receiver|payee|payto|asset|token|currency|ceil|cents?|dollar|threshold|upto|morethan|percall|testnet|mainnet|wallet|address|^(?:net|max|cap|limit|to|value|coin|payer|from)$|^max|limit$|cap$/;

/** お金の上限・網・受取先・資産のつもりの引数か。これが効いていない答えでは「払ってよい」と言わない。読めない名前も止める側に数える。 */
export function limitsPayment(arg: IgnoredArgument): boolean {
  return arg.name.startsWith("(") || LIMIT_WORDS.test(plain(arg.name));
}

/** 「This answer did not use chain. Call again with network.」 */
export function ignoredNote(args: readonly IgnoredArgument[]): string {
  const names = args.slice(0, IGNORED_MAX).map((a) => a.name);
  const meant = [...new Set(args.flatMap((a) => (a.did_you_mean ? [a.did_you_mean] : [])))];
  const more = args.length > names.length ? ` and ${args.length - names.length} more` : "";
  return `This answer did not use ${names.join(", ")}${more}.${meant.length > 0 ? ` Call again with ${meant.join(", ")}.` : ""}`;
}

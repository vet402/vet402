// ============================================================
// 売り手が「この財布は自分たちのもの」と申告した (payer, payee) の組。
//
// 売り手が自分のテスト用財布で自分の出品に払うと、索引上は他人の買いに見える
// （funder_wallets に同じ funder が無いかぎり sameCluster は当たらない）。
// 売り手本人の申告があれば、その組は同一管理下なので wash_flag self_deal にし、
// settlement_30d_real（wash_flag none）から外す。
//
// payer だけでなく payee も鍵にする。申告は「自分の出品に払った分」についてで、
// 同じ財布が他の売り手に払った分は申告の範囲の外だから none のまま残す。
//
// 測定 payer 一覧（measurement-payers.ts）とは別。あちらは公開頁で測定を名乗る
// 他社で、こちらは売り手自身の財布。旗も self_deal で、measurement ではない。
//
// 優先順位は classifyWash のまま test > measurement > self_deal > circular。
// 方法論の頁（#seller-declared-wallets）に出すのは name・chain・payer・payee・
// publicSource・addedOn だけ。source と quote は私信の内部記録で、公開面に出さない。
// ============================================================
import { payeeId } from "@/lib/ids/canonical";

export type SellerDeclaredWallet = {
  /** CAIP-2 */
  chain: string;
  /** 申告された財布。eip155 は小文字。 */
  payer: string;
  /** その売り手の payTo。eip155 は小文字。 */
  payee: string;
  /** chain:payer。分類と backfill がこの文字列で照合する。 */
  payerId: string;
  /** chain:payee。 */
  payeeId: string;
  name: string;
  /** 申告の出所（内部の記録。公開面には出さない）。 */
  source: string;
  /** 申告の文（内部の記録。私信なので売り手の同意なしに公開面へ出さない）。 */
  quote: string;
  /** 公開頁に出す出所。私信の宛先や時刻までは出さない。 */
  publicSource: string;
  /** YYYY-MM-DD（UTC）。一覧に足した日。 */
  addedOn: string;
};

const BASE = "eip155:8453";
const FMF_TEST_WALLET = "0xd6cd400d93f01d97f737a85e16867c2aeb1003e5";
const FMF_PAY_TO = "0xb2070a4a874e7141e551890a3642bf7b24a1a148";

export const SELLER_DECLARED_WALLETS: readonly SellerDeclaredWallet[] = [
  {
    chain: BASE,
    payer: FMF_TEST_WALLET,
    payee: FMF_PAY_TO,
    payerId: payeeId(BASE, FMF_TEST_WALLET),
    payeeId: payeeId(BASE, FMF_PAY_TO),
    name: "fmf (publicrecords)",
    source: "Seller email to support@vet402.com, 2026-12-06 19:45 UTC",
    quote: "That wallet is ours, so please don't count its calls as buyer demand.",
    publicSource: "Seller email to vet402, 2026-12-06",
    addedOn: "2026-12-07",
  },
];

function norm(id: string): string {
  return id.startsWith("eip155:") ? id.toLowerCase() : id;
}

const PAIR_KEYS: ReadonlySet<string> = new Set(
  SELLER_DECLARED_WALLETS.map((w) => `${norm(w.payerId)}>${norm(w.payeeId)}`),
);

/** eip155 は住所の大文字小文字を同一と見る。それ以外の chain は文字列のまま。 */
export function isSellerDeclaredPair(
  payerId: string | null | undefined,
  payeeId: string | null | undefined,
): boolean {
  if (!payerId || !payeeId) return false;
  return PAIR_KEYS.has(`${norm(payerId)}>${norm(payeeId)}`);
}

/**
 * 既に索引した行を self_deal へ移すときの次の旗。
 * test と measurement は動かさない（classifyWash で self_deal より先）。
 * 一覧に無い組は動かさない。一覧の組の none / circular は self_deal に揃える。
 */
export function nextSellerDeclaredWashFlag(current: string, payerId: string | null, payeeId: string | null): string {
  if (!isSellerDeclaredPair(payerId, payeeId)) return current;
  if (current === "test" || current === "measurement") return current;
  return "self_deal";
}

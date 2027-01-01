// ============================================================
// 購入元ウォレットの USDC 残高の関門（Issue #29 の C・2026-09-17）。
//
// 何が起きたか: 2026-09-13〜15 に Base の購入元ウォレット
// （0xc9c7b38C0942914fC8EA12063BC92dcd3b581670）の USDC が尽きた（9/16 実測残高
// 0.000275 USDC）。その間も L1 は署名を続け、売り手は我々の支払いを 402 で断り、
// 台帳には `settle_failed`・402・tx なしが 972 行（965 エンドポイント）書かれた。
// **我々の資金切れを、売り手の失敗として記録した。**
//
// 守ること:
//   - 支払い付きリクエストに署名する**前**に、そのチェーンの購入元の USDC 残高が
//     今回の額に足りるかを見る。足りなければ署名しない。
//   - 残高を読めなければ**署名しない側**へ倒す（読めない＝足りると仮定しない）。
//   - RPC 呼び出しは 1 バッチでチェーンごとに 1 回（結果も失敗もキャッシュする）。
//     このバッチで既に署名した額を差し引いて比べる（決済が非同期でも過大に見積もらない）。
//   - 台帳には行を書かない（l1-runner 側）。行を書くと、その売り手はスイープ窓の
//     あいだ再選択されず、初回購入の枠と「未購入を先に」の並びも狂い、facts の
//     last_attempt_at に我々の資金切れが売り手の時刻として出る。chain_daily_cap と
//     同じ作法で、翌バッチにまた候補になる。資金切れはバッチの summary と
//     サーバログ（observatory.l1.payer_unfunded）に出す。
//   - チェーンごとに別の残高（2026-09-17 Arc レーン）。Arc は Base と同じ EOA だが、
//     Arc の USDC は Base の USDC ではない。同じ鍵でも残高は chain で分けて読む。
//     Celo（2026-10-10）も同じ: 同じ EOA・Celo の USDC（0xcebA…118C）を Celo の RPC で読む。
//     BNB Chain（2026-10-19）も同じ EOA。読むのは USD1（18 桁）。返すのは台帳の 6 桁へ切り捨てた額。
//     ガスの BNB は見ない（EIP-3009 は facilitator が出す）。
//     Arbitrum One（2026-10-22）も同じ EOA・ネイティブ USDC（0xaf88…5831）を Arbitrum の RPC で読む。
//     ガスの ETH は見ない（EIP-3009 は facilitator が出す）。USDC.e は読まない。
//     Avalanche C-Chain（2026-10-26）も同じ EOA・ネイティブ USDC（0xB97E…8a6E）を Avalanche の RPC で読む。
//     ガスの AVAX は見ない（EIP-3009 は facilitator が出す）。USDC.e は読まない。
// ============================================================
import { SOLANA_USDC_MINT } from "./sol402-payer";
import { ARC_USDC, ARBITRUM_USDC, AVALANCHE_USDC, BASE_USDC, BNB_LEDGER_SCALE, BNB_USD1, CELO_USDC } from "./x402-payer";
import { getArcPublicClient } from "@/lib/chain/arc";
import { getArbitrumPublicClient } from "@/lib/chain/arbitrum";
import { getAvalanchePublicClient } from "@/lib/chain/avalanche";
import { getBnbPublicClient } from "@/lib/chain/bnb";
import { getCeloPublicClient } from "@/lib/chain/celo";
import { readTempoUsdcBalance } from "./mpp-payer";
import { redactForLog } from "./redact";

/** tempo（2026-09-17 Tempo レーン）: 同じ EOA・USDC.e の balanceOf・TEMPO_RPC_URL。 */
/**
 * "xrpl"（2026-09-17）: 残高は RLUSD（account_lines・6 桁 units に切り捨て）。XRPL は手数料を
 * 我々が XRP で払うので、準備金を引いた XRP が手数料に足りなければ **読めなかった扱いで throw**
 * ——署名しない側へ倒れ、行を書かず、ログに理由（xrpl_fee_unfunded）が残る。
 * "stellar"（2026-10-18）: classic USDC の trustline を Horizon で読む。7 桁 stroops を 6 桁 units に
 * 切り捨てる。trustline が無い・未承認・読めないは throw（署名しない側）。公開 Horizon へは倒れない。
 * "bnb"（2026-10-19）: 同じ EOA の USD1（18 桁）を 6 桁へ切り捨てる。読めなければ throw（署名しない側）。
 * "arbitrum"（2026-10-22）: 同じ EOA のネイティブ USDC。読めなければ throw（署名しない側）。
 * "avalanche"（2026-10-26）: 同じ EOA のネイティブ USDC。読めなければ throw（署名しない側）。
 * "hedera"（2026-11-27）: 払い手の HBAR を mirror node で読み、Hedera ネットワークの為替で台帳の 6 桁へ切り捨てる。
 *   手数料は facilitator（fee payer）が払うので、HBAR の手数料ぶんは引かない。読めなければ throw（署名しない側）。
 */
export type PayerChain = "base" | "solana" | "arc" | "tempo" | "xrpl" | "celo" | "stellar" | "bnb" | "arbitrum" | "arc_gateway" | "avalanche" | "hedera";

/** 購入元（owner）の USDC 残高を基本単位（6 桁）で返す。読めなければ throw する。 */
export type PayerUsdcBalanceReader = (input: { chain: PayerChain; owner: string }) => Promise<bigint>;

export type FundsVerdict =
  | { ok: true }
  | { ok: false; reason: "insufficient"; balanceUnits: string; committedUnits: string; reservedUnits?: string }
  | { ok: false; reason: "unreadable"; error: string };

type ChainState = { read: Promise<{ balance: bigint } | { error: string }>; committed: bigint };

/**
 * 記録用の誤り文字列（2026-09-17 レビュー）。viem の transport エラーは RPC の URL を
 * 本文に含み、URL には鍵が入る形（…/v2/<key>）がある。summary・ログ・台帳のどこにも
 * URL を落とさないよう、`https?://…` を伏字にしてから 300 字に切る。
 *
 * 2026-09-19（横断監査 W4）: 本体は ./redact へ移した——同じ形の書き込みが l1-runner と
 * settlement-verify にもあり、そちらから payer-funds（Solana / Arc / Tempo の client を
 * 引く）を import させたくないため。ここは呼び手の互換のために再輸出する。
 */
export { redactForLog } from "./redact";

/**
 * 1 バッチぶんの残高台帳。`check` は署名の前、`commit` は署名の直前に呼ぶ。
 */
export function createPayerFunds(reader: PayerUsdcBalanceReader) {
  const chains = new Map<PayerChain, ChainState>();
  const reserves = new Map<PayerChain, bigint>();
  const stateFor = (chain: PayerChain, owner: string): ChainState => {
    let s = chains.get(chain);
    if (!s) {
      s = {
        read: reader({ chain, owner }).then(
          (balance) => (typeof balance === "bigint" && balance >= 0n ? { balance } : { error: `invalid balance: ${String(balance)}` }),
          (error: unknown) => ({ error: redactForLog(error) }),
        ),
        committed: 0n,
      };
      chains.set(chain, s);
    }
    return s;
  };
  return {
    /**
     * 取り置き（2027-01-01）: 承認済みでまだ買っていない依頼の合計。普通の巡回の購入は、残高からこの額を引いた残りでしか払えない。
     * 依頼そのものの購入は `forRequest: true` で取り置きを使える。置かないチェーンは従来どおり。
     */
    setReserve(chain: PayerChain, units: bigint): void {
      reserves.set(chain, units > 0n ? units : 0n);
    },
    async check(chain: PayerChain, owner: string, amount: bigint, opts: { forRequest?: boolean } = {}): Promise<FundsVerdict> {
      const s = stateFor(chain, owner);
      const r = await s.read;
      if ("error" in r) return { ok: false, reason: "unreadable", error: r.error };
      const reserved = opts.forRequest ? 0n : (reserves.get(chain) ?? 0n);
      if (r.balance - s.committed - reserved < amount) {
        return {
          ok: false,
          reason: "insufficient",
          balanceUnits: String(r.balance),
          committedUnits: String(s.committed),
          ...(reserved > 0n ? { reservedUnits: String(reserved) } : {}),
        };
      }
      return { ok: true };
    },
    commit(chain: PayerChain, owner: string, amount: bigint): void {
      stateFor(chain, owner).committed += amount;
    },
  };
}

export type PayerFunds = ReturnType<typeof createPayerFunds>;

const ERC20_BALANCE_OF_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/**
 * 本番の読み手。Base は BASE_RPC_URL、Solana は SOLANA_RPC_URL。未設定は throw（公開 RPC へ無言で倒れない）。
 * Arc は ARC_RPC_URL、未設定なら公開 RPC https://rpc.mainnet.arc.io（オーナー指定 2026-09-17・chain/arc.ts）。
 * Celo は CELO_RPC_URL、未設定なら公開 RPC https://forno.celo.org（2026-10-10・chain/celo.ts・Arc と同じ扱い）。
 * BNB は BNB_RPC_URL、未設定なら公開 RPC https://bsc-dataseed.bnbchain.org（2026-10-19・chain/bnb.ts）。
 * Arbitrum は ARBITRUM_RPC_URL、未設定なら公開 RPC https://arb1.arbitrum.io/rpc（2026-10-22・chain/arbitrum.ts・Celo と同じ扱い）。
 * Avalanche は AVALANCHE_RPC_URL、未設定なら公開 RPC https://api.avax.network/ext/bc/C/rpc（2026-10-26・chain/avalanche.ts・Arbitrum と同じ扱い）。
 * 読むのは USD1 の balanceOf だけ。18 桁を 6 桁へ切り捨てて返す。ネイティブの BNB は読まない。
 * Stellar は STELLAR_HORIZON_URL。未設定は throw（公開 Horizon へ無言で倒れない）。
 * どのチェーンも、読めなければ throw → 呼び手は署名しない側へ倒す。
 */
export const defaultPayerUsdcBalance: PayerUsdcBalanceReader = async ({ chain, owner }) => {
  if (chain === "tempo") return await readTempoUsdcBalance(owner);
  if (chain === "xrpl") {
    const { XRPL_FEE_DROPS, createXrplJsonRpc, getRlusdBalanceUnits, getXrpSpendableDrops } = await import("./xrpl402-payer");
    // XRPL_RPC_URL 未設定は createXrplJsonRpc が throw → 「読めない」＝署名しない（base/solana と同じ）。
    const rpc = createXrplJsonRpc();
    const [rlusd, spendable] = await Promise.all([getRlusdBalanceUnits(owner, rpc), getXrpSpendableDrops(owner, rpc)]);
    if (spendable < BigInt(XRPL_FEE_DROPS)) {
      throw new Error(`xrpl_fee_unfunded: ${spendable} drops spendable after reserve < fee ${XRPL_FEE_DROPS}`);
    }
    return rlusd;
  }
  if (chain === "stellar") {
    const { readStellarUsdcLedgerUnits } = await import("./settlement-verify-stellar");
    return await readStellarUsdcLedgerUnits(owner);
  }
  if (chain === "hedera") {
    const { hederaL1Network, ledgerUnitsFromTinybarsFloor, readHederaExchangeRate, readHederaHbarTinybars } = await import("./hedera402-payer");
    const network = hederaL1Network();
    const [tinybars, rate] = await Promise.all([readHederaHbarTinybars(network, owner), readHederaExchangeRate(network)]);
    return ledgerUnitsFromTinybarsFloor(tinybars, rate);
  }
  if (chain === "arc") {
    const client = getArcPublicClient("live");
    return await client.readContract({
      address: ARC_USDC as `0x${string}`,
      abi: ERC20_BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [owner as `0x${string}`],
    });
  }
  if (chain === "celo") {
    const client = getCeloPublicClient("live");
    return await client.readContract({
      address: CELO_USDC as `0x${string}`,
      abi: ERC20_BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [owner as `0x${string}`],
    });
  }
  if (chain === "bnb") {
    const client = getBnbPublicClient("live");
    const raw = await client.readContract({
      address: BNB_USD1 as `0x${string}`,
      abi: ERC20_BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [owner as `0x${string}`],
    });
    // 18 桁 → 台帳の 6 桁。余りは切り捨て（署名できる額に数えない）。0 も 0。
    return raw / BNB_LEDGER_SCALE;
  }
  if (chain === "arbitrum") {
    const client = getArbitrumPublicClient("live");
    return await client.readContract({
      address: ARBITRUM_USDC as `0x${string}`,
      abi: ERC20_BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [owner as `0x${string}`],
    });
  }
  if (chain === "avalanche") {
    const client = getAvalanchePublicClient("live");
    return await client.readContract({
      address: AVALANCHE_USDC as `0x${string}`,
      abi: ERC20_BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [owner as `0x${string}`],
    });
  }
  // Gateway の残高はウォレットの USDC ではない。ここに落ちると Solana の読みに流れるので、先に止める。
  if (chain === "arc_gateway") throw new Error("arc_gateway_balance_is_not_wallet_usdc");
  if (chain === "base") {
    const rpc = process.env.BASE_RPC_URL?.trim();
    if (!rpc) throw new Error("base_rpc_unset: BASE_RPC_URL is required to read the payer's USDC balance");
    const { createPublicClient, http } = await import("viem");
    const { base } = await import("viem/chains");
    const client = createPublicClient({ chain: base, transport: http(rpc, { timeout: 5_000, retryCount: 1 }) });
    return await client.readContract({
      address: BASE_USDC as `0x${string}`,
      abi: ERC20_BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [owner as `0x${string}`],
    });
  }
  const rpc = process.env.SOLANA_RPC_URL?.trim();
  if (!rpc) throw new Error("solana_rpc_unset: SOLANA_RPC_URL is required to read the payer's USDC balance");
  const { Connection, PublicKey } = await import("@solana/web3.js");
  const { getAssociatedTokenAddressSync } = await import("./spl-token-lite");
  const conn = new Connection(rpc, "confirmed");
  const ata = getAssociatedTokenAddressSync(new PublicKey(SOLANA_USDC_MINT), new PublicKey(owner));
  const { value } = await conn.getTokenAccountBalance(ata, "confirmed");
  return BigInt(value.amount);
};

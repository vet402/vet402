// ============================================================
// L1 決済のオンチェーン照合（2026-08-23 監査 C-4 の本丸）。
//
// **settled の定義を置き換える。**
//   旧: 売り手が PAYMENT-RESPONSE で success:true と何らかの文字列を返した
//   新: 我々がチェーンで確認した
//
// なぜ要るか: 決済の真偽値も tx ハッシュも、売り手が返すヘッダの中身だった
// （parseSettlementResponse は「空でない文字列」以外を何も見ていなかった）。
// 売り手は決済せずに success:true と架空のハッシュを返すだけで「決済成功」の
// 行を作れ、その行が公開台帳・公開バッジ・CSV になり、2026-08-22 以降は
// スコアの最上位軸にも流れた。「決済txハッシュを公開している、検算してくれ」
// という製品の中心主張が、自分では一度も検算していない状態だった。
//
// ここでやる照合は、既存の x402-verify.ts（顧客が申告した tx の検証）とは
// 別物。あちらは「送信元が一致する Transfer レグのどれか」を採るが、L1 では
// **期待値が全部わかっている**——誰にいくらどのトークンで払うつもりだったかを
// 自分で決めて署名している。だから「どれか」ではなく完全一致を要求する。
//
// 意図的に厳しい側へ倒している箇所と、その理由:
//   - チェーンIDを毎回読む。BASE_RPC_URL が Base を指している保証はどこにも
//     無かった（監査 H-4）。別チェーンの同名イベントを Base の決済と読むのが
//     一番静かな失敗の仕方なので、最初に潰す。2026-09-17（Arc レーン）からは
//     期待するチェーン ID と USDC を購入行の network から x402-payer の表
//     （EVM_PAY_CHAINS）で引く——Arc の行を Base の RPC で読まない、の同じ規律。
//   - 確定数を要求する。この照合は日次 cron で購入の何時間も後に走るので、
//     深めの確定数はタダで買える。reorg で消えた tx を「確認済み」と刻まない。
//   - Transfer レグは from / to / value / トークンの4つすべてが期待値と一致する
//     ものだけを採る。同額の無関係な transfer や、別トークンの同名イベントを
//     決済と読まない。
// ============================================================
import { keccak256, parseAbi, toBytes } from "viem";
import { getPublicClient } from "@/lib/chain/client";
import { getArcPublicClient } from "@/lib/chain/arc";
import { getBnbPublicClient, getBnbVerifyClient } from "@/lib/chain/bnb";
import { getArbitrumPublicClient } from "@/lib/chain/arbitrum";
import { getAvalanchePublicClient } from "@/lib/chain/avalanche";
import { getCeloPublicClient } from "@/lib/chain/celo";
import { ARBITRUM_CHAIN, AVALANCHE_CHAIN, BNB_CHAIN_ID, BNB_LEDGER_SCALE, evmChainFor, type EvmPayChain } from "./x402-payer";
import { isWellFormedSettlementTx } from "@/lib/validation/settlement-tx";
// 2026-09-19（横断監査 W4）: detail は DB に残る。RPC の URL（鍵入りの形がある）を伏せてから書く。
import { redactForLog } from "./redact";
import { receiptMissing, type EvmVerifyClient, type SettlementVerifyResult } from "./settlement-verify-types";
export { receiptMissing, type EvmVerifyClient, type SettlementVerifyResult };

/** ERC-20 Transfer(address,address,uint256) */
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/**
 * EIP-3009 `AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)`
 * ——**我々の署名とこの tx を結びつける唯一の材料**（2026-09-04 監査 P1-1）。
 *
 * それまでの照合は「payer→payTo の USDC Transfer が金額ちょうど」しか見ておらず、
 * 我々の署名とも購入行とも結びついていなかった。同じ payTo × 同じ価格の
 * endpoint は本番実測で 253 グループ・1,477 試行あり、最大 27 endpoint に
 * 1 本の tx を使い回して全部 settled にできた。
 *
 * nonce は我々が randomBytes(32) で作って署名した値で、売り手には選べない。
 * USDC は消費時にこのイベントを出すので、「その tx の中で、我々の nonce が、
 * 我々の authorizer で使われたか」はチェーンだけで判定できる。
 *
 * 値は keccak で導く（ハードコードした 32 バイトは誰にも検算できない）。
 * 本番の実レシート 2 件で実在を確認済み（2026-09-04・Base mainnet・canonical USDC）:
 *   0x3bcba4fb5894d8aecd7be5fd287935ed19ea6dbe28e948f6402b59201a3f462c
 *   0xcebaa481ece766ab38251fe37806ccb8a66a7f4b619fb37ca186a9fd3cdf6b28
 * どちらも topics[1] が payer、topics[2] が nonce だった。
 */
export const AUTHORIZATION_USED_TOPIC = keccak256(toBytes("AuthorizationUsed(address,bytes32)"));

/**
 * チェーンごとの読み取りクライアント（2026-09-17 Arc レーン）。Base は従来どおり
 * chain/client（BASE_RPC_URL）。Arc は **ARC_RPC_URL 必須**——無ければ null を返し、
 * 呼び手は chain_not_yet_verifiable で未確認のまま置く（索引の `ARC_RPC_URL_unset` と
 * 同じ作法。公開 RPC へ黙って倒れて「確認済み」を刻まない。残高読みの公開 RPC
 * フォールバックは署名を止める側に倒れるので別扱い）。
 * Celo（2026-10-10）も Arc と同じ: **CELO_RPC_URL 必須**。無ければ null（未確認のまま置く）。Base の client へ
 * 落とさない——落とすと Celo の行をいつも wrong_chain（計器の故障）として鳴らし、そのバッチの Celo の行を全部飛ばす。
 * BNB Chain（2026-10-19）も同じ: 公開 RPC へ黙って倒さない。Base の client へ落とさない。2026-10-20 から照合のレシート読みは
 * BNB_VERIFY_RPC_URL（無ければ BNB_RPC_URL・どちらも無ければ null。chain/bnb.ts の bnbVerifyRpcUrl）。
 * Arbitrum One（2026-10-22）も Arc / Celo と同じ: **ARBITRUM_RPC_URL 必須**。無ければ null（未確認のまま置く）。
 * Base の client へ落とさない——落とすと Arbitrum の行をいつも wrong_chain（計器の故障）として鳴らし、そのバッチの
 * Arbitrum の行を全部飛ばす。
 * Avalanche C-Chain（2026-10-26）も同じ: **AVALANCHE_RPC_URL 必須**。無ければ null。Base の client へ落とさない。
 * 表に無い EVM は照合器が無い＝ chain_not_yet_verifiable のまま置く。
 */
function clientFor(chain: EvmPayChain): EvmVerifyClient | null {
  if (chain.chainId === 5042) {
    if (!process.env.ARC_RPC_URL?.trim()) return null;
    return getArcPublicClient("live");
  }
  if (chain.chainId === 42220) {
    if (!process.env.CELO_RPC_URL?.trim()) return null;
    return getCeloPublicClient("live");
  }
  // BNB（2026-10-20）: 照合は古いレシートを読むので BNB_VERIFY_RPC_URL を先に見る（bnbVerifyRpcUrl の注記）。
  if (chain.chainId === BNB_CHAIN_ID) return getBnbVerifyClient();
  if (chain.chainId === ARBITRUM_CHAIN.chainId) {
    if (!process.env.ARBITRUM_RPC_URL?.trim()) return null;
    return getArbitrumPublicClient("live");
  }
  if (chain.chainId === AVALANCHE_CHAIN.chainId) {
    if (!process.env.AVALANCHE_RPC_URL?.trim()) return null;
    return getAvalanchePublicClient("live");
  }
  return getPublicClient();
}

/**
 * 支払い証明が使う clientFor。Base の getPublicClient は RPC 未設定で throw する。
 * ここでは null に倒す。公開 RPC へは倒さない。
 */
export function evmVerifyClientFor(chain: EvmPayChain): EvmVerifyClient | null {
  try {
    return clientFor(chain);
  } catch {
    return null;
  }
}

/** clientFor が null を返したチェーンの、未設定の env の名前（照合の detail に残す）。 */
function rpcEnvOf(chain: EvmPayChain): string {
  if (chain.chainId === 42220) return "CELO_RPC_URL";
  if (chain.chainId === BNB_CHAIN_ID) return "BNB_VERIFY_RPC_URL_and_BNB_RPC_URL";
  if (chain.chainId === ARBITRUM_CHAIN.chainId) return "ARBITRUM_RPC_URL";
  if (chain.chainId === AVALANCHE_CHAIN.chainId) return "AVALANCHE_RPC_URL";
  return "ARC_RPC_URL";
}

/**
 * 要求する確定数。
 *
 * この照合は日次 cron が購入の何時間も後に走るので、実際の確定数は数千〜数万に
 * なる。つまり 32 は「厳しい」のではなく **タダ**で、その代わり浅い reorg で
 * 消えた tx を「確認済み」として恒久記録する事故を確実に防ぐ。
 * 逆に購入直後に同期で照合しようとすると、これは待ち時間になる——だから
 * 照合は非同期の cron に置いてある。
 */
export const REQUIRED_CONFIRMATIONS = 32n;


const AUTHORIZATION_STATE_ABI = parseAbi(["function authorizationState(address authorizer, bytes32 nonce) view returns (bool)"]);

/** authorizationState を読む面（テストでは偽物を注入する）。 */
export type AuthorizationStateClient = Pick<ReturnType<typeof getPublicClient>, "getChainId" | "readContract">;

/**
 * 我々が署名した EIP-3009 の認可が、チェーンで使われたか（USDC の authorizationState(payer, nonce)）。
 * 2026-09-29 独立レビュー（CRITICAL）: 売り手の名指した tx を「見つからない」と確定する前に、お金が動いていないことを
 * チェーンで確かめる材料。true＝使われた（どこかの tx で決済された）、false＝使われていない、null＝読めない・対象外
 * （Base / Arc / Celo / BNB / Arbitrum / Avalanche 以外・nonce や payer の形が違う・RPC の失敗・チェーン ID の食い違い）。null は「確かめられない」なので、
 * 呼び手は確定しない側に倒す。
 */
export async function readAuthorizationState(
  input: { network: string; payer: string; nonce: string },
  deps?: { client?: AuthorizationStateClient },
): Promise<boolean | null> {
  const chain = input.network.startsWith("eip155:") ? evmChainFor(input.network) : null;
  if (!chain) return null;
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.payer) || !/^0x[0-9a-fA-F]{64}$/.test(input.nonce)) return null;
  let client: AuthorizationStateClient | null;
  if (deps?.client) client = deps.client;
  else if (chain.chainId === 5042) client = process.env.ARC_RPC_URL?.trim() ? getArcPublicClient("live") : null;
  // Celo（2026-10-10）: Arc と同じく env 必須。無ければ null＝「確かめられない」（呼び手は確定しない側に倒す）。
  else if (chain.chainId === 42220) client = process.env.CELO_RPC_URL?.trim() ? getCeloPublicClient("live") : null;
  // BNB（2026-10-19）: Celo と同じく env 必須。無ければ null＝「確かめられない」。
  else if (chain.chainId === BNB_CHAIN_ID) client = process.env.BNB_RPC_URL?.trim() ? getBnbPublicClient("live") : null;
  // Arbitrum（2026-10-22）: Celo と同じく env 必須。無ければ null＝「確かめられない」。
  else if (chain.chainId === ARBITRUM_CHAIN.chainId) client = process.env.ARBITRUM_RPC_URL?.trim() ? getArbitrumPublicClient("live") : null;
  // Avalanche（2026-10-26）: Arbitrum と同じく env 必須。無ければ null＝「確かめられない」。
  else if (chain.chainId === AVALANCHE_CHAIN.chainId) client = process.env.AVALANCHE_RPC_URL?.trim() ? getAvalanchePublicClient("live") : null;
  else client = getPublicClient();
  if (!client) return null;
  try {
    if ((await client.getChainId()) !== chain.chainId) return null;
    const used = await client.readContract({
      address: chain.usdc as `0x${string}`,
      abi: AUTHORIZATION_STATE_ABI,
      functionName: "authorizationState",
      args: [input.payer as `0x${string}`, input.nonce as `0x${string}`],
    });
    return used === true ? true : used === false ? false : null;
  } catch {
    return null;
  }
}

function topicToAddress(topic: string): string {
  return `0x${topic.slice(-40)}`.toLowerCase();
}

/**
 * 1件の L1 決済主張をチェーンで確かめる。
 *
 * 期待値（payTo / amount / payer）は**我々が署名したときの値**を渡すこと。
 * 売り手が返した値を渡してはいけない——それでは自己申告の照合にしかならない。
 */
export async function verifyL1Settlement(
  input: {
    txHash: string;
    network: string;
    expectedPayTo: string;
    expectedPayer: string;
    expectedAmountUnits: string;
    /**
     * 我々が署名した EIP-3009 の nonce（x402_l1_purchases.auth_nonce）。
     * **これがあるときだけ**、その nonce の AuthorizationUsed を要求する。
     * 旧行（2026-09-04 の記帳より前）は null で来るので従来の判定に落ちる——
     * 持っていない証拠を理由に、無実の売り手を refuted にしない。
     */
    expectedAuthNonce?: string | null;
    /** Hedera だけ: 払った額（tinybar）と資産。台帳の raw_response_meta.hedera から渡す（amount_units は USD 6 桁）。 */
    expectedNativeAmount?: string | null;
    expectedNativeAsset?: string | null;
  },
  deps?: { client?: EvmVerifyClient; /** Tempo の照合器へ渡す client（テスト用）。 */ tempoClient?: EvmVerifyClient },
): Promise<SettlementVerifyResult> {
  const { txHash, network, expectedPayTo, expectedPayer, expectedAmountUnits } = input;

  // Solana の決済は署名の形も検証手順も別物なので、専用の照合器へ委譲する
  // （2026-09-04・それまでは chain_not_yet_verifiable で止まり、Solana の
  // L1 購入 38 件が settled 0 件のまま滞留していた）。
  if (network.startsWith("solana:")) {
    const { verifySolanaSettlement } = await import("./settlement-verify-solana");
    return verifySolanaSettlement(input);
  }
  // XRPL（2026-09-17）: validated + tesSUCCESS + Destination/Account/delivered_amount + 署名 blob の hash。
  if (network.startsWith("xrpl:")) {
    const { verifyXrplSettlement } = await import("./settlement-verify-xrpl");
    return verifyXrplSettlement(input);
  }
  // Stellar（2026-10-18）: Horizon で successful・払い手・宛先・額（7 桁で完全一致）・USDC（classic か SAC）。
  // Base の client で読むと chain_not_yet_verifiable のままになる。
  if (network.startsWith("stellar:")) {
    const { verifyStellarSettlement } = await import("./settlement-verify-stellar");
    return verifyStellarSettlement(input);
  }
  // Hedera（2026-11-27）: mirror node で SUCCESS・取引 ID が我々の署名したもの・HBAR が tinybar で完全一致。
  if (network.startsWith("hedera:")) {
    const { verifyHederaSettlement } = await import("./settlement-verify-hedera");
    return verifyHederaSettlement(input);
  }

  // Tempo（MPP・2026-09-17）: USDC.e の Transfer / TransferWithMemo を TEMPO_RPC_URL で読む専用の照合器。
  // ここ（Base の client・Base の USDC）で読むと wrong_chain にしかならない。
  if (network === "eip155:4217") {
    const { verifyTempoSettlement } = await import("./settlement-verify-tempo");
    return verifyTempoSettlement(input, deps?.tempoClient ? { client: deps.tempoClient } : undefined);
  }

  // それ以外のチェーンには照合器が無い。「EVM のやり方で読めなかった」を
  // 「偽物」と言うのは、測っていないものを所見にすることなので、専用の理由で
  // 返して未確認のまま置く。EVM でも、署名の表（EVM_PAY_CHAINS）に無いチェーンは
  // 同じ——期待するチェーン ID も USDC も我々は持っていない。
  const chain = network.startsWith("eip155:") ? evmChainFor(network) : null;
  if (!chain) {
    return { ok: false, reason: "chain_not_yet_verifiable", detail: network };
  }

  if (!isWellFormedSettlementTx(txHash, "evm")) {
    return { ok: false, reason: "malformed_tx" };
  }

  const client: EvmVerifyClient | null = deps?.client ?? clientFor(chain);
  if (!client) {
    return { ok: false, reason: "chain_not_yet_verifiable", detail: `${network}: ${rpcEnvOf(chain)}_unset` };
  }

  // 1. まず「いま読んでいるのは本当にその購入のチェーンか」（Base 8453 / Arc 5042 / Celo 42220 / BNB 56）。
  let chainId: number;
  let tip: bigint;
  try {
    [chainId, tip] = await Promise.all([client.getChainId(), client.getBlockNumber()]);
  } catch (error) {
    return { ok: false, reason: "rpc_unavailable", detail: redactForLog(error).slice(0, 200) };
  }
  if (chainId !== chain.chainId) {
    return { ok: false, reason: "wrong_chain", detail: `rpc reports chainId ${chainId}, purchase is on ${chain.caip2}` };
  }

  // 2. レシート。
  let receipt: Awaited<ReturnType<typeof client.getTransactionReceipt>>;
  try {
    receipt = await client.getTransactionReceipt({ hash: txHash as `0x${string}` });
  } catch (error) {
    // 2026-09-29 独立レビュー（CRITICAL）: 以前は例外を全部 tx_not_found にしていた（「存在しない」と「RPC が
    // 答えられなかった」を区別していなかった）。tx_not_found は売り手の名指した tx の期限（settlement-verifier.ts）の
    // 材料になるので、RPC が「その tx のレシートは無い」と答えたときだけにする。タイムアウト・429・接続の失敗は
    // rpc_unavailable（どちらも一時的な理由で、status は倒さない）。
    return receiptMissing(error)
      ? { ok: false, reason: "tx_not_found" }
      : { ok: false, reason: "rpc_unavailable", detail: redactForLog(error).slice(0, 200) };
  }
  if (!receipt || receipt.status !== "success") {
    return { ok: false, reason: "tx_reverted" };
  }

  // 3. 確定数。
  const confirmations = tip >= receipt.blockNumber ? tip - receipt.blockNumber + 1n : 0n;
  if (confirmations < REQUIRED_CONFIRMATIONS) {
    return {
      ok: false,
      reason: "insufficient_confirmations",
      detail: `${confirmations} < ${REQUIRED_CONFIRMATIONS}`,
    };
  }

  // 4. 期待どおりの USDC Transfer が実際に入っているか。4条件すべて一致。
  const payToLower = expectedPayTo.toLowerCase();
  const payerLower = expectedPayer.toLowerCase();
  const usdcLower = chain.usdc.toLowerCase();
  let expectedValue: bigint;
  try {
    expectedValue = BigInt(expectedAmountUnits);
  } catch {
    return { ok: false, reason: "no_matching_transfer", detail: "unparseable expected amount" };
  }
  // BNB の USD1 は 18 桁。台帳の expectedAmountUnits は 6 桁。チェーン上の額は
  // 台帳 × 10^12 と完全一致のときだけ（1 単位の過不足も不一致）。他チェーンは 6 桁のまま。
  if (chain.chainId === BNB_CHAIN_ID) expectedValue *= BNB_LEDGER_SCALE;

  const matched = receipt.logs.some((log) => {
    if (log.address?.toLowerCase() !== usdcLower) return false;
    if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) return false;
    const from = log.topics[1];
    const to = log.topics[2];
    if (!from || !to) return false;
    if (topicToAddress(from) !== payerLower) return false;
    if (topicToAddress(to) !== payToLower) return false;
    let value: bigint;
    try {
      value = BigInt(log.data);
    } catch {
      return false;
    }
    return value === expectedValue;
  });

  if (!matched) {
    return {
      ok: false,
      reason: "no_matching_transfer",
      detail: `no USDC Transfer ${payerLower}→${payToLower} of ${expectedAmountUnits} in ${txHash}`,
    };
  }

  // 5. **この tx が我々のこの購入のものか**（2026-09-04 監査 P1-1）。
  //
  // 4 まででわかるのは「payer から payTo へ期待額の USDC が動いた tx がある」
  // までで、それは同じ payTo・同じ価格の別の購入でも成り立つ。売り手は自分が
  // 受け取った過去の tx ハッシュを返すだけで、払っていない購入を settled に
  // できた。結びつけの材料は EIP-3009 の nonce——我々が randomBytes(32) で
  // 作って署名した値で、売り手には選べず、USDC が消費時に
  // AuthorizationUsed(authorizer, nonce) として必ず出す。
  const expectedNonce = input.expectedAuthNonce?.trim().toLowerCase();
  if (expectedNonce) {
    const nonceUsed = receipt.logs.some((log) => {
      if (log.address?.toLowerCase() !== usdcLower) return false;
      if (log.topics[0]?.toLowerCase() !== AUTHORIZATION_USED_TOPIC) return false;
      const authorizer = log.topics[1];
      const nonce = log.topics[2];
      if (!authorizer || !nonce) return false;
      if (topicToAddress(authorizer) !== payerLower) return false;
      return nonce.toLowerCase() === expectedNonce;
    });
    if (!nonceUsed) {
      return {
        ok: false,
        reason: "nonce_not_used",
        detail: `authorization ${expectedNonce} was not consumed by ${payerLower} in ${txHash}`.slice(0, 200),
      };
    }
  }

  // 6. ブロック時刻。読めなくても照合の成否は変わらない（日次軸のためだけ）。
  let blockTimestamp: Date | null = null;
  try {
    const block = await client.getBlock({ blockNumber: receipt.blockNumber });
    blockTimestamp = new Date(Number(block.timestamp) * 1000);
  } catch {
    blockTimestamp = null;
  }

  return { ok: true, blockTimestamp, confirmations, blockNumber: receipt.blockNumber };
}

/**
 * その tx の中で、payer が authorizer として消費した EIP-3009 nonce（小文字 0x 付き 64 桁）の一覧
 * （2026-09-29・遅延回収の曖昧さの解消に使う・recover-late.ts linkAmbiguousByNonce）。
 *
 * 同じ payer から同じ payTo へ同額の支払いが 30 分の窓に 2 本あると、索引（settlements）には nonce が無いので
 * どちらの購入の tx か決められず、遅延回収はどちらにも貼らなかった（2026-09-29 監査: penny402.fun の tarot と
 * koan が 16 秒違いで同額・同宛先。着金は 2 本とも実在し、頁は「決済を確認できず」と書いていた）。
 * nonce は我々が署名した値なので、レシートの AuthorizationUsed を読めば持ち主の行が 1 つに決まる。
 *
 * 読めない（照合器の無いチェーン・RPC の失敗・レシート無し・revert）なら null。null は「貼らない」に倒す。
 * ここでは確定数を見ない: 貼った行は settle_claimed になり、照合器が確定数・Transfer・nonce を改めて全部見る。
 */
export async function readAuthorizationNonces(
  input: { network: string; txHash: string; payer: string },
  deps?: { client?: EvmVerifyClient },
): Promise<string[] | null> {
  const chain = input.network.startsWith("eip155:") || input.network === "base" ? evmChainFor(input.network) : null;
  if (!chain) return null;
  if (!isWellFormedSettlementTx(input.txHash, "evm")) return null;
  const client: EvmVerifyClient | null = deps?.client ?? clientFor(chain);
  if (!client) return null;
  try {
    const chainId = await client.getChainId();
    if (chainId !== chain.chainId) return null;
    const receipt = await client.getTransactionReceipt({ hash: input.txHash as `0x${string}` });
    if (!receipt || receipt.status !== "success") return null;
    const usdcLower = chain.usdc.toLowerCase();
    const payerLower = input.payer.toLowerCase();
    const out: string[] = [];
    for (const log of receipt.logs) {
      if (log.address?.toLowerCase() !== usdcLower) continue;
      if (log.topics[0]?.toLowerCase() !== AUTHORIZATION_USED_TOPIC) continue;
      const authorizer = log.topics[1];
      const nonce = log.topics[2];
      if (!authorizer || !nonce) continue;
      if (topicToAddress(authorizer) !== payerLower) continue;
      out.push(nonce.toLowerCase());
    }
    return out;
  } catch {
    return null;
  }
}

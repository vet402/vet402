// 支払い証明のチェーン読み。購入の照合（verifyL1Settlement）は期待額を要求するので呼ばない。
// 同じ RPC の作りと、レシート / 残高差分 / Horizon の読み方だけを使い回す。
// 確定数（32 / 64）は待たない。成功したレシートがあれば confirmed。
import { BNB_CAIP2 } from "@/lib/chain/bnb";
import { payableAssetsOnNetwork } from "@/lib/find/pay-with";
import { canonicalNetworkId, chainLabel } from "@/lib/observatory/chains";
import { TEMPO_CHAIN_ID, TEMPO_USDC_E } from "@/lib/observatory/mpp-payer";
import { evmVerifyClientFor, receiptMissing, type EvmVerifyClient } from "@/lib/observatory/settlement-verify";
import { usdcOwnerDelta, createSolanaVerifyRpc, type SolanaTokenBalance, type SolanaVerifyRpc } from "@/lib/observatory/settlement-verify-solana";
import {
  readStellarSettlementMovement,
  type StellarHorizonReader,
} from "@/lib/observatory/settlement-verify-stellar";
import { defaultTempoVerifyClient, TEMPO_TRANSFER_TOPIC, TEMPO_TRANSFER_WITH_MEMO_TOPIC } from "@/lib/observatory/settlement-verify-tempo";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { EVM_PAY_CHAINS, evmChainFor, type EvmPayChain } from "@/lib/observatory/x402-payer";
import {
  RLUSD_ISSUER,
  XRPL_MAINNET_CAIP2,
  createXrplJsonRpc,
  isRlusdAsset,
  rlusdToUnitsFloor,
  type XrplRpc,
} from "@/lib/observatory/xrpl402-payer";
import { readXrplTxResponse } from "@/lib/observatory/settlement-verify-xrpl";
import { STELLAR_PUBNET_CAIP2 } from "@/lib/observatory/stellar402-payer";
import { readReceiptAgain, secondReceiptReaderFor } from "./second-reader";
import { SETTLEMENT_TX_FORMS, isWellFormedSettlementTx, type SettlementChain } from "@/lib/validation/settlement-tx";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const TEMPO_CAIP2 = `eip155:${TEMPO_CHAIN_ID}`;
const SOLANA_REFERENCE_MIN = 32;

export type PaymentProofReaders = {
  evm?: (chain: EvmPayChain) => EvmVerifyClient | null | Promise<EvmVerifyClient | null>;
  /** evm が「レシートは無い」と答えた時だけ聞く読み手。null はその網に 2 番目が無い。evm を渡して省くと 2 番目は無い。 */
  evmAgain?: (chain: EvmPayChain) => EvmVerifyClient | null;
  tempo?: () => EvmVerifyClient | null | Promise<EvmVerifyClient | null>;
  solana?: () => SolanaVerifyRpc | null | Promise<SolanaVerifyRpc | null>;
  xrpl?: () => XrplRpc | null | Promise<XrplRpc | null>;
  stellar?: () => StellarHorizonReader | null | Promise<StellarHorizonReader | null>;
};

export type ChainMovement = {
  state: "confirmed" | "failed" | "not_found" | "unavailable";
  block: string | null;
  from: string | null;
  to: string | null;
  asset: string | null;
  amount: string | null;
  /** 複数の送金候補があり、宛先・金額・token を fail にできない。 */
  ambiguous?: boolean;
  /** 読んだ送金の宛先が 2 つ以上あり、どれが支払いの相手か決まらない。同じ宛先への 2 本は決まる。 */
  recipientUndecided?: boolean;
  /** Stellar: 同じ宛先への送金が 2 本以上。ambiguous は他の読み手の判定を変えるので使わない。 */
  severalTransfers?: boolean;
  /** XRPL: 成功した Payment だが、受け取られた額が答えに無い。 */
  transferUnread?: boolean;
  /**
   * payer を渡したとき: その財布から出た送金を読めたか。true = 読めた / false = 読める送金はあるが、その財布からの物が無い /
   * null = 言えない（payer なし、読める送金が無い、その財布が読まない資産を動かしている）。
   */
  payerFound?: boolean | null;
};

export type ReadPaymentOptions = {
  /**
   * true なら、その網で vet402 が受ける資産（pay-with の表）の送金を全部読み、recipientUndecided と payerFound も返す。
   * 既定は網ごとの決済資産 1 つで、答えの欄も従来のまま（ERC-8004 の照合と safepay の報告が使う）。
   */
  allAcceptedAssets?: boolean;
};

type Supported =
  | { kind: "evm"; caip: string; chain: EvmPayChain }
  | { kind: "tempo"; caip: string }
  | { kind: "solana"; caip: string }
  | { kind: "xrpl"; caip: string }
  | { kind: "stellar"; caip: string };

export type ClassifiedNetwork = { kind: "supported"; network: Supported } | { kind: "unsupported"; caip: string };

type Leg = { from: string; to: string; asset: string; amount: bigint };

export function classifyPaymentNetwork(raw: string): ClassifiedNetwork {
  const caip = canonicalNetworkId(raw.trim());
  if (caip === TEMPO_CAIP2) return { kind: "supported", network: { kind: "tempo", caip } };
  if (caip.startsWith("eip155:")) {
    const chain = evmChainFor(caip);
    if (chain) return { kind: "supported", network: { kind: "evm", caip: chain.caip2, chain } };
  }
  if (caip.startsWith("solana:") && caip.slice("solana:".length).length >= SOLANA_REFERENCE_MIN) {
    return { kind: "supported", network: { kind: "solana", caip } };
  }
  if (caip === XRPL_MAINNET_CAIP2) return { kind: "supported", network: { kind: "xrpl", caip } };
  if (caip === STELLAR_PUBNET_CAIP2) return { kind: "supported", network: { kind: "stellar", caip } };
  return { kind: "unsupported", caip };
}

export function settlementChainOf(network: Supported): SettlementChain {
  if (network.kind === "solana") return "solana";
  if (network.kind === "xrpl") return "xrpl";
  if (network.kind === "stellar") return "stellar";
  return "evm";
}

export function isReadableTx(tx: string, network: Supported): boolean {
  return isWellFormedSettlementTx(tx, settlementChainOf(network));
}

const CHAIN_NAME = { solana: "Solana", xrpl: "XRP Ledger", stellar: "Stellar" } as const;

/**
 * invalid_transaction の文。形と例は、検査と同じ表（SETTLEMENT_TX_FORMS）から出す。
 * 読む網ならその網の形だけ、読めない網の名前なら読む網の全部。呼び手の書いた網の文字は写さない。
 */
export function settlementTxMessage(networkRaw: string): string {
  const say = (names: string, chain: SettlementChain) => `On ${names} it is ${SETTLEMENT_TX_FORMS[chain].form}, for example ${SETTLEMENT_TX_FORMS[chain].example}.`;
  const head = "transaction must be a transaction id on that chain.";
  const hit = networkRaw.trim() === "" ? null : classifyPaymentNetwork(networkRaw);
  if (hit?.kind === "supported") {
    const n = hit.network;
    return `${head} ${say(n.kind === "evm" ? n.chain.label : n.kind === "tempo" ? chainLabel(n.caip) : CHAIN_NAME[n.kind], settlementChainOf(n))}`;
  }
  const evm = [...EVM_PAY_CHAINS.map((c) => c.label), chainLabel(TEMPO_CAIP2)];
  return [
    head,
    say(`${evm.slice(0, -1).join(", ")} and ${evm.at(-1)}`, "evm"),
    ...(["solana", "xrpl", "stellar"] as const).map((k) => say(CHAIN_NAME[k], k)),
  ].join(" ");
}

/** その網で読む資産の名前。readPaymentOnChain を allAcceptedAssets で呼んだときの範囲。 */
export function assetsReadOn(network: Supported): string[] {
  if (network.kind === "tempo") return ["USDC.e"];
  if (network.kind === "xrpl") return ["XRP", "issued currencies such as RLUSD"];
  if (network.kind === "stellar") return ["USDC", "other assets moved by payment operations"];
  const accepted = payableAssetsOnNetwork(network.caip).map((a) => a.symbol as string);
  return network.caip === BNB_CAIP2 ? ["USD1", ...accepted] : accepted;
}

function evmAssetsOf(chain: EvmPayChain, options: ReadPaymentOptions | undefined): string[] {
  if (!options?.allAcceptedAssets) return [chain.usdc];
  return [chain.usdc, ...payableAssetsOnNetwork(chain.caip2).flatMap((a) => a.ids)];
}

export async function readPaymentOnChain(
  network: Supported,
  tx: string,
  payer: string | null,
  readers: PaymentProofReaders | undefined,
  options?: ReadPaymentOptions,
): Promise<ChainMovement> {
  const read = await readMovement(network, tx, payer, readers, options);
  if (options?.allAcceptedAssets) return read;
  delete read.recipientUndecided;
  delete read.severalTransfers;
  delete read.transferUnread;
  delete read.payerFound;
  return read;
}

async function readMovement(
  network: Supported,
  tx: string,
  payer: string | null,
  readers: PaymentProofReaders | undefined,
  options: ReadPaymentOptions | undefined,
): Promise<ChainMovement> {
  if (network.kind === "evm") return readEvm(network.chain, evmAssetsOf(network.chain, options), tx, payer, readers);
  if (network.kind === "tempo") {
    return readTempo(tx, payer, readers?.tempo, options?.allAcceptedAssets ? [TEMPO_FEE_MANAGER] : []);
  }
  if (network.kind === "solana") return readSolana(network.caip, tx, payer, readers?.solana);
  if (network.kind === "xrpl") return readXrpl(tx, payer, readers?.xrpl);
  return readStellar(tx, payer, readers?.stellar);
}

async function callReader<T>(fn: () => T | null | Promise<T | null>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

function empty(state: ChainMovement["state"], block: string | null = null): ChainMovement {
  return { state, block, from: null, to: null, asset: null, amount: null };
}

function fromLeg(state: "confirmed" | "failed", block: string | null, leg: Leg | null, ambiguous = false): ChainMovement {
  if (!leg) return empty(state, block);
  return {
    state,
    block,
    from: leg.from,
    to: leg.to,
    asset: leg.asset,
    amount: leg.amount.toString(),
    ...(ambiguous ? { ambiguous: true } : {}),
  };
}

function topicToAddress(topic: string): string {
  return `0x${topic.slice(-40)}`.toLowerCase();
}

/** Tempo の手数料の受け口。ここへの Transfer は網の手数料で、支払いではない。 */
const TEMPO_FEE_MANAGER = "0xfeec000000000000000000000000000000000000";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

function pickLeg(
  legs: Leg[],
  payer: string | null,
  normalize: (s: string) => string,
): { leg: Leg | null; ambiguous: boolean; candidates: number; recipients: number } {
  const positive = legs.filter((leg) => leg.amount > 0n);
  // Celo で手数料を USDC で払うと、burn（宛先 0x0）と mint（送り元 0x0）が Transfer になる。支払いではない。
  const candidates = positive.filter(
    (leg) => normalize(leg.from) !== normalize(ZERO_ADDRESS) && normalize(leg.to) !== normalize(ZERO_ADDRESS),
  );
  const pool = payer === null ? candidates : candidates.filter((leg) => normalize(leg.from) === normalize(payer));
  let best: Leg | null = null;
  for (const leg of pool) {
    if (!best || leg.amount > best.amount) best = leg;
  }
  return {
    leg: best,
    ambiguous: pool.length >= 2,
    candidates: candidates.length,
    recipients: new Set(pool.map((leg) => normalize(leg.to))).size,
  };
}

/** payer の送金を読めたか。payer が読まない資産を動かしている取引では、無いと言わない。 */
function payerFoundOf(payer: string | null, legFound: boolean, readable: number, movedUnread: boolean): boolean | null {
  if (payer === null) return null;
  if (legFound) return true;
  return readable > 0 && !movedUnread ? false : null;
}

type ReceiptLike = {
  from?: string | null;
  status?: string;
  blockNumber?: bigint | number;
  logs?: readonly { address?: string; topics?: readonly string[]; data?: string }[];
};

async function readEvmLike(
  expectedChainId: number,
  assets: readonly string[],
  topics: readonly string[],
  tx: string,
  payer: string | null,
  client: EvmVerifyClient,
  feeRecipients: readonly string[] = [],
  second: EvmVerifyClient | null = null,
): Promise<ChainMovement> {
  const chainIdPromise = client.getChainId();
  const receiptPromise = client
    .getTransactionReceipt({ hash: tx as `0x${string}` })
    .then((receipt) => ({ ok: true as const, receipt }))
    .catch((error: unknown) => ({ ok: false as const, error }));
  let chainId: number;
  try {
    chainId = Number(await chainIdPromise);
  } catch {
    return empty("unavailable");
  }
  if (!Number.isFinite(chainId) || chainId !== expectedChainId) return empty("unavailable");
  const got = await receiptPromise;
  let receipt: ReceiptLike | null;
  if (got.ok) receipt = got.receipt as ReceiptLike | null;
  else if (!receiptMissing(got.error)) return empty("unavailable");
  else if (!second) return empty("not_found");
  else {
    const again = await readReceiptAgain(expectedChainId, tx, client, second);
    if (again.kind !== "receipt") return empty(again.kind === "missing" ? "not_found" : "unavailable");
    receipt = again.receipt as ReceiptLike;
  }
  if (!receipt) return empty("unavailable");
  const block = decimal(receipt.blockNumber);
  if (receipt.status !== "success") return empty("failed", block);
  const assetSet = new Set(assets.map((asset) => asset.toLowerCase()));
  const topicSet = new Set(topics.map((topic) => topic.toLowerCase()));
  const legs: Leg[] = [];
  // 取引を送った財布は、Transfer に出ない網の通貨で払っていることがある。送金が無いとは言わない。
  let payerMovedUnread = payer !== null && receipt.from?.toLowerCase() === payer.toLowerCase();
  for (const log of receipt.logs ?? []) {
    const topic0 = log.topics?.[0]?.toLowerCase();
    if (!topic0 || !topicSet.has(topic0)) continue;
    const fromTopic = log.topics?.[1];
    const toTopic = log.topics?.[2];
    if (!fromTopic || !toTopic || !log.data) continue;
    if (feeRecipients.includes(topicToAddress(toTopic))) {
      if (payer !== null && topicToAddress(fromTopic) === payer.toLowerCase()) payerMovedUnread = true;
      continue;
    }
    const assetLower = log.address?.toLowerCase();
    if (!assetLower || !assetSet.has(assetLower)) {
      if (payer !== null && topicToAddress(fromTopic) === payer.toLowerCase()) payerMovedUnread = true;
      continue;
    }
    let amount: bigint;
    try {
      amount = BigInt(log.data);
    } catch {
      continue;
    }
    legs.push({ from: topicToAddress(fromTopic), to: topicToAddress(toTopic), asset: assetLower, amount });
  }
  const picked = pickLeg(legs, payer, (s) => s.toLowerCase());
  return {
    ...fromLeg("confirmed", block, picked.leg, picked.ambiguous),
    recipientUndecided: picked.recipients >= 2,
    payerFound: payerFoundOf(payer, picked.leg !== null, picked.candidates, payerMovedUnread),
  };
}

async function readEvm(
  chain: EvmPayChain,
  assets: readonly string[],
  tx: string,
  payer: string | null,
  readers: PaymentProofReaders | undefined,
): Promise<ChainMovement> {
  const reader = readers?.evm;
  const client = await callReader(() => (reader ? reader(chain) : evmVerifyClientFor(chain)));
  if (!client) return empty("unavailable");
  const second = readers?.evmAgain ? readers.evmAgain(chain) : reader ? null : secondReceiptReaderFor(chain.chainId);
  return readEvmLike(chain.chainId, assets, [TRANSFER_TOPIC], tx, payer, client, [], second);
}

async function readTempo(
  tx: string,
  payer: string | null,
  reader: PaymentProofReaders["tempo"],
  feeRecipients: readonly string[],
): Promise<ChainMovement> {
  const client = await callReader(() => (reader ? reader() : defaultTempoVerifyClient()));
  if (!client) return empty("unavailable");
  const topics = [TEMPO_TRANSFER_TOPIC, TEMPO_TRANSFER_WITH_MEMO_TOPIC];
  return readEvmLike(TEMPO_CHAIN_ID, [TEMPO_USDC_E], topics, tx, payer, client, feeRecipients);
}

async function readSolana(
  caip: string,
  tx: string,
  payer: string | null,
  reader: PaymentProofReaders["solana"],
): Promise<ChainMovement> {
  const rpc = await callReader(() => (reader ? reader() : createSolanaVerifyRpc()));
  if (!rpc) return empty("unavailable");
  const reference = caip.slice("solana:".length);
  let genesis: string;
  try {
    genesis = await rpc.getGenesisHash();
  } catch {
    return empty("unavailable");
  }
  if (!genesis.startsWith(reference)) return empty("unavailable");

  let status: Awaited<ReturnType<SolanaVerifyRpc["getSignatureStatus"]>>;
  try {
    status = await rpc.getSignatureStatus(tx);
  } catch {
    return empty("unavailable");
  }
  if (!status.value) return empty("not_found");
  const slot = decimal(status.value.slot);
  if (status.value.err !== null && status.value.err !== undefined) return empty("failed", slot);
  const confirmation = status.value.confirmationStatus;
  if (confirmation !== "confirmed" && confirmation !== "finalized") return empty("not_found");

  let body: Awaited<ReturnType<SolanaVerifyRpc["getTransaction"]>>;
  try {
    body = await rpc.getTransaction(tx, { maxSupportedTransactionVersion: 1 });
  } catch {
    return empty("unavailable");
  }
  if (!body) return empty("not_found");
  const block = decimal(body.slot) ?? slot;
  if (!body.meta) return empty("unavailable");
  if (body.meta.err !== null && body.meta.err !== undefined) return empty("failed", block);

  const pre = body.meta.preTokenBalances ?? [];
  const post = body.meta.postTokenBalances ?? [];
  const owners = new Set<string>();
  for (const row of [...pre, ...post]) {
    if (row.mint === SOLANA_USDC_MINT && row.owner) owners.add(row.owner);
  }
  const legs: Leg[] = [];
  let bestReceived: { owner: string; received: bigint } | null = null;
  let receivers = 0;
  for (const owner of owners) {
    const delta = usdcOwnerDelta(pre, post, owner, SOLANA_USDC_MINT);
    if (delta.sent > 0n) legs.push({ from: owner, to: "", asset: SOLANA_USDC_MINT, amount: delta.sent });
    if (delta.received > 0n) receivers += 1;
    if (delta.received > 0n && (!bestReceived || delta.received > bestReceived.received)) {
      bestReceived = { owner, received: delta.received };
    }
  }
  const sent = pickLeg(legs, payer, (s) => s);
  const payerFound = payerFoundOf(payer, sent.leg !== null, sent.candidates, payer !== null && sentOtherMint(pre, post, payer));
  if (!sent.leg) return { ...empty("confirmed", block), payerFound };
  // 残高の増減だけでは、送り手も受け手も2人以上の時に誰が誰へ払ったか決まらない。別人への支払いを宛先と言わない。
  const paired = legs.length === 1 || receivers === 1;
  const to = paired && bestReceived && bestReceived.owner !== sent.leg.from ? bestReceived.owner : null;
  return {
    state: "confirmed",
    block,
    from: sent.leg.from,
    to,
    asset: SOLANA_USDC_MINT,
    amount: sent.leg.amount.toString(),
    ...(sent.ambiguous ? { ambiguous: true } : {}),
    recipientUndecided: receivers >= 2,
    payerFound,
  };
}

/** その持ち主の USDC 以外の残高が減っているか（読まない資産を動かしたか）。 */
function sentOtherMint(pre: readonly SolanaTokenBalance[], post: readonly SolanaTokenBalance[], owner: string): boolean {
  const mints = new Set(pre.filter((row) => row.owner === owner && row.mint !== SOLANA_USDC_MINT).map((row) => row.mint));
  return [...mints].some((mint) => usdcOwnerDelta(pre, post, owner, mint).sent > 0n);
}

async function readXrpl(tx: string, payer: string | null, reader: PaymentProofReaders["xrpl"]): Promise<ChainMovement> {
  const rpc = await callReader(() => (reader ? reader() : createXrplJsonRpc()));
  if (!rpc) return empty("unavailable");
  try {
    const info = asRec((await rpc("server_info", {})).info);
    const networkId = info?.network_id;
    if (typeof networkId === "number" && networkId !== 0) return empty("unavailable");
  } catch {
    return empty("unavailable");
  }

  const hash = tx.trim().toUpperCase();
  let raw: Record<string, unknown>;
  try {
    raw = await rpc("tx", { transaction: hash, binary: false });
  } catch (error) {
    if (/txnNotFound/.test(String(error))) return empty("not_found");
    return empty("unavailable");
  }
  const parsed = readXrplTxResponse(raw);
  const block = parsed.ledgerIndex === null ? null : String(parsed.ledgerIndex);
  if (!parsed.validated) return empty("not_found");
  if (!parsed.meta) return empty("unavailable");
  if (parsed.meta.TransactionResult !== "tesSUCCESS") return empty("failed", block);
  if (parsed.tx.TransactionType !== "Payment") return empty("confirmed", block);

  const account = typeof parsed.tx.Account === "string" ? parsed.tx.Account : null;
  const destination = typeof parsed.tx.Destination === "string" ? parsed.tx.Destination : null;
  if (payer && account !== payer) return { ...empty("confirmed", block), payerFound: account === null ? null : false };
  const payerFound = payer ? true : null;
  const delivered = parsed.meta.delivered_amount ?? parsed.meta.DeliveredAmount;
  if (typeof delivered === "string" && /^\d+$/.test(delivered) && account && destination) {
    return { state: "confirmed", block, from: account, to: destination, asset: "XRP", amount: delivered, payerFound };
  }
  const iou = asRec(delivered);
  if (!iou || !account || !destination) return { ...empty("confirmed", block), payerFound, transferUnread: true };
  const currency = typeof iou.currency === "string" ? iou.currency : null;
  const issuer = typeof iou.issuer === "string" ? iou.issuer : null;
  if (!currency) return { ...empty("confirmed", block), payerFound, transferUnread: true };
  // 発行者が読めない IOU に正規の発行者を補わない（どの資産か決まらないので null）。
  const asset = !issuer ? null : isRlusdAsset(currency) ? `RLUSD:${issuer}` : `${currency}:${issuer}`;
  let amount: string | null = null;
  if (isRlusdAsset(currency) && issuer === RLUSD_ISSUER && typeof iou.value === "string") {
    const units = rlusdToUnitsFloor(iou.value);
    amount = units === null ? null : units.toString();
  }
  return { state: "confirmed", block, from: account, to: destination, asset, amount, payerFound };
}

async function readStellar(
  tx: string,
  payer: string | null,
  reader: PaymentProofReaders["stellar"],
): Promise<ChainMovement> {
  const horizon = reader ? await callReader(() => reader()) : undefined;
  if (reader && !horizon) return empty("unavailable");
  const read = await readStellarSettlementMovement({ txHash: tx, payer }, horizon ? { horizon } : undefined);
  if (read.state === "confirmed") {
    return {
      state: "confirmed",
      block: read.block,
      from: read.from,
      to: read.to,
      asset: read.asset,
      amount: read.amount,
      recipientUndecided: read.recipientUndecided,
      severalTransfers: read.severalTransfers,
      payerFound: read.payerFound,
    };
  }
  if (read.state === "failed") return empty("failed", read.block);
  if (read.state === "not_found") return empty("not_found");
  return empty("unavailable");
}

function decimal(value: bigint | number | null | undefined): string | null {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return null;
}

function asRec(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

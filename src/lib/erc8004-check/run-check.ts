// ============================================================
// Erc8004CheckInput、Erc8004CheckDeps、Erc8004CheckError、runErc8004Check、triStateOk を export する。
// 入口: Erc8004CheckInput、Erc8004CheckDeps、Erc8004CheckError、runErc8004Check、triStateOk。
// ============================================================
import { DeadlineExceededError } from "@/lib/util/deadline";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import {
  classifyPaymentNetwork,
  isReadableTx,
  readPaymentOnChain,
  type PaymentProofReaders,
} from "@/lib/payment-proof/chain";
import {
  declaredAgentPayees,
  enrichProofFromFeedback,
  extractProofOfPayment,
  extractRollupTransactionProof,
  hashFeedbackBody,
  isVet402WeeklyRollup,
  readFeedbackUri,
  type FeedbackUriReader,
  type ProofOfPayment,
} from "./feedback-uri";
import { probeRollupPaymentTx } from "./rollup-probe";
import { ledgerUnitsToExactStroops } from "@/lib/observatory/settlement-verify-stellar";
import { STELLAR_USDC_ISSUER, STELLAR_USDC_SAC } from "@/lib/observatory/stellar402-payer";
import { addressInPayTargets, resolveAgentPayTargets, type AgentPayTargets } from "./payto";
import {
  decideVerdict,
  classifyRecipient,
  payerLinkable,
  triFromMatchesClient,
  type PaymentNetworkKind,
} from "./verdict";
import {
  ERC8004_CHECK_CHAIN,
  findFeedbackLog,
  parseAgentIdParam,
  parseClientParam,
  parseErc8004Chain,
  parseFeedbackIndexParam,
  readOnChainFeedbackMeta,
  isFeedbackIndexOutOfBounds,
  resolveClientForIndex,
  resolveFeedbackIndex,
  type FindFeedbackLogResult,
  type FeedbackLogSlice,
  type RegistryReaders,
} from "./registry-read";
import type {
  Erc8004CheckChecks,
  Erc8004CheckProofSource,
  Erc8004CheckResult,
  Erc8004CheckTriState,
  Erc8004CheckVerdict,
} from "./types";

export type Erc8004CheckInput = {
  chain?: string | null;
  agentId?: string | null;
  client?: string | null;
  feedbackIndex?: string | null;
};

export type Erc8004CheckDeps = {
  now?: () => Date;
  readers?: RegistryReaders;
  paymentReaders?: PaymentProofReaders;
  fetchFeedbackUri?: FeedbackUriReader;
  resolvePayTargets?: (agentId: bigint, chainId: number) => Promise<AgentPayTargets>;
  findFeedbackLog?: (
    agentId: bigint,
    client: import("viem").Address,
    feedbackIndex: bigint,
    chainId: number,
    readers?: RegistryReaders,
  ) => Promise<FindFeedbackLogResult | FeedbackLogSlice | null>;
  lookupPurchaseNetwork?: (txHash: string) => Promise<string | null>;
};

export type Erc8004CheckError =
  | "invalid_chain"
  | "invalid_agent_id"
  | "missing_client_or_index"
  | "invalid_client"
  | "invalid_feedback_index"
  | "feedback_not_found"
  | "ambiguous_feedback_index";

const EMPTY_CHECKS: Erc8004CheckChecks = {
  tx_exists: "unknown",
  to_matches_agent_payTo_or_wallet: "unknown",
  from_matches_client: "unknown",
  amount: "unknown",
  token: "unknown",
  block_time: "unknown",
  feedback_hash: "unknown",
};

export async function runErc8004Check(
  input: Erc8004CheckInput,
  deps?: Erc8004CheckDeps,
): Promise<Erc8004CheckResult | { error: Erc8004CheckError }> {
  const chain = parseErc8004Chain(input.chain ?? null);
  if (!chain.ok) return { error: "invalid_chain" };

  const agentId = parseAgentIdParam(input.agentId ?? null);
  if (agentId === null) return { error: "invalid_agent_id" };

  const clientParam = parseClientParam(input.client ?? null);
  if (input.client && clientParam === null) return { error: "invalid_client" };

  const indexParam = parseFeedbackIndexParam(input.feedbackIndex ?? null);
  if (input.feedbackIndex && indexParam === null) return { error: "invalid_feedback_index" };

  if (!clientParam && indexParam === null) return { error: "missing_client_or_index" };

  const rpc = deps?.readers?.publicClient;

  let client = clientParam;
  let feedbackIndex = indexParam;

  if (client && feedbackIndex === null) {
    const last = await resolveFeedbackIndex(agentId, client, chain.chainId, rpc);
    if (last === null) return { error: "feedback_not_found" };
    feedbackIndex = last;
  }

  if (!client && feedbackIndex !== null) {
    try {
      const resolved = await resolveClientForIndex(agentId, feedbackIndex, chain.chainId, rpc, deps?.readers);
      if (resolved.status === "ambiguous") return { error: "ambiguous_feedback_index" };
      if (resolved.status === "not_found") return { error: "feedback_not_found" };
      client = resolved.client;
    } catch (error) {
      if (error instanceof DeadlineExceededError) return { error: "ambiguous_feedback_index" };
      throw error;
    }
  }

  if (!client || feedbackIndex === null) return { error: "feedback_not_found" };

  const sources: Erc8004CheckResult["sources"] = [];
  let meta: Awaited<ReturnType<typeof readOnChainFeedbackMeta>>;
  try {
    meta = await readOnChainFeedbackMeta(agentId, client, feedbackIndex, chain.chainId, rpc);
  } catch (error) {
    if (isFeedbackIndexOutOfBounds(error)) return { error: "feedback_not_found" };
    throw error;
  }
  sources.push({
    kind: "reputation_registry",
    detail: `readFeedback agent=${agentId} client=${client} index=${feedbackIndex}`,
  });

  const loadLog = deps?.findFeedbackLog ?? findFeedbackLog;
  const logLookup = normalizeFindFeedbackLogResult(
    await loadLog(agentId, client, feedbackIndex, chain.chainId, deps?.readers),
  );
  if (logLookup.kind === "deadline") {
    return logScanDeadlineResult({
      chain,
      agentId,
      client,
      feedbackIndex,
      meta,
      sources,
      deps,
    });
  }
  // readFeedback just returned this feedback, so a search that says "not found" is a read that disagrees with the registry.
  if (logLookup.kind === "not_found") throw new Error("erc8004: the registry has this feedback but the log search did not find it");
  const log = logLookup.log;
  sources.push({
    kind: "new_feedback_log",
    detail: log.txHash ? `tx=${log.txHash}` : "getLogs",
  });

  const payTargets = deps?.resolvePayTargets
    ? await deps.resolvePayTargets(agentId, chain.chainId)
  : await resolveAgentPayTargets(agentId, chain.chainId);
  sources.push({ kind: "identity_registry", detail: "owner/agentWallet" });
  if (payTargets.vet402PayTo) {
    sources.push({
      kind: "vet402_erc8004_match",
      detail: `payTo=${payTargets.vet402PayTo} kind=${payTargets.matchKind ?? "owner"}`,
    });
  }

  // A feedback written with an empty feedbackURI carries no payment proof to check.
  if (!log.feedbackURI || log.feedbackURI.trim() === "") {
    return baseResult({
      verdict: "no_proof",
      no_proof_reason: "no_feedback_uri",
      chain,
      agentId,
      client,
      feedbackIndex,
      log,
      meta,
      proof: null,
      checks: { ...EMPTY_CHECKS },
      sources,
      deps,
    });
  }

  const reader = deps?.fetchFeedbackUri;
  let body: string;
  try {
    const fetched = await readFeedbackUri(log.feedbackURI, reader);
    body = fetched.body;
    sources.push({ kind: "feedback_uri", detail: Array.from(onchainTextForOutput(log.feedbackURI)).slice(0, 120).join("") });
  } catch {
    return baseResult({
      verdict: "unreadable",
      unreadable_reason: "feedback_uri_unreadable",
      chain,
      agentId,
      client,
      feedbackIndex,
      log,
      meta,
      proof: null,
      checks: { ...EMPTY_CHECKS, feedback_hash: "unknown" },
      sources,
      deps,
    });
  }

  const checks: Erc8004CheckChecks = { ...EMPTY_CHECKS };
  const bodyHash = hashFeedbackBody(body);
  checks.feedback_hash = bodyHash.toLowerCase() === String(log.feedbackHash).toLowerCase() ? "pass" : "fail";
  if (checks.feedback_hash === "fail") {
    let proof: ProofOfPayment | null = null;
    try {
      const p = JSON.parse(body) as unknown;
      proof = extractProofOfPayment(p);
    } catch {
      proof = null;
    }
    return baseResult({
      verdict: "mismatch",
      reasons: ["feedback_hash"],
      chain,
      agentId,
      client,
      feedbackIndex,
      log,
      meta,
      proof,
      checks,
      sources,
      deps,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    return baseResult({
      verdict: "unreadable",
      chain,
      agentId,
      client,
      feedbackIndex,
      log,
      meta,
      proof: null,
      checks,
      sources,
      deps,
    });
  }

  let proof = extractProofOfPayment(parsed);
  let proofSource: Erc8004CheckProofSource | undefined;
  if (proof?.txHash) {
    proofSource = "proofOfPayment";
  } else {
    proof = extractRollupTransactionProof(parsed);
    if (proof?.txHash) proofSource = "rollup_transactions";
  }
  if (!proof?.txHash) {
    return baseResult({
      verdict: "no_proof",
      no_proof_reason: "no_proof_in_feedback",
      chain,
      agentId,
      client,
      feedbackIndex,
      log,
      meta,
      proof: null,
      checks,
      sources,
      deps,
    });
  }
  if (proofSource) checks.proof_source = proofSource;

  proof = enrichProofFromFeedback(parsed, proof);
  const declaredPayees = declaredAgentPayees(parsed);
  const rollupRoot = isVet402WeeklyRollup(parsed) ? (parsed as Record<string, unknown>) : null;
  const agentCaip = rollupRoot && typeof rollupRoot.agentCaip === "string" ? rollupRoot.agentCaip : undefined;
  const paymentCheck = await verifyProofOnChain(
    proof,
    client,
    payTargets,
    declaredPayees,
    checks,
    sources,
    deps?.paymentReaders,
    proofSource === "rollup_transactions"
      ? {
          rollup: true,
          agentCaip,
          feedbackUri: log.feedbackURI,
          lookupPurchaseNetwork: deps?.lookupPurchaseNetwork,
        }
      : undefined,
  );
  if (paymentCheck.unreadable) {
    return baseResult({
      verdict: "unreadable",
      unreadable_reason: "proof_tx_not_found_on_known_chains",
      chain,
      agentId,
      client,
      feedbackIndex,
      log,
      meta,
      proof,
      checks,
      sources,
      deps,
    });
  }
  if (paymentCheck.resolvedChain) {
    proof = { ...proof, chain: paymentCheck.resolvedChain };
    checks.proof_chain = paymentCheck.resolvedChain;
  }
  const decided = decideVerdict(checks, paymentCheck.hadPayment, {
    recipientUnconfirmed: paymentCheck.recipientUnconfirmed,
    amountStated: Boolean(proof.amount),
  });
  return baseResult({
    verdict: decided.verdict,
    reasons: decided.reasons,
    unreadable_reason: decided.unreadable_reason,
    chain,
    agentId,
    client,
    feedbackIndex,
    log,
    meta,
    proof,
    checks,
    sources,
    deps,
  });
}

type VerifyProofOptions = {
  rollup?: boolean;
  agentCaip?: string;
  feedbackUri?: string;
  lookupPurchaseNetwork?: (txHash: string) => Promise<string | null>;
};

async function verifyProofOnChain(
  proof: ProofOfPayment,
  client: string,
  payTargets: Awaited<ReturnType<typeof resolveAgentPayTargets>>,
  declaredPayees: string[],
  checks: Erc8004CheckChecks,
  sources: Erc8004CheckResult["sources"],
  readers?: PaymentProofReaders,
  options?: VerifyProofOptions,
): Promise<{ hadPayment: boolean; resolvedChain?: string; unreadable?: boolean; recipientUnconfirmed?: boolean }> {
  let recipientUnconfirmed = false;
  const proofTo = (proof.to ?? proof.toAddress ?? null)?.trim() ?? null;
  let paymentKind: PaymentNetworkKind = "unsupported";

  const declaredPayer = (proof.from ?? proof.fromAddress ?? null)?.trim() ?? null;
  let payerForRead: string | null = declaredPayer;
  if (declaredPayer && !payerLinkable(client, declaredPayer)) {
    payerForRead = null;
  }

  let classified: ReturnType<typeof classifyPaymentNetwork>;
  let movement: Awaited<ReturnType<typeof readPaymentOnChain>>;
  let resolvedChain: string | undefined;

  if (options?.rollup && proof.txHash) {
    const probe = await probeRollupPaymentTx(proof.txHash, payerForRead, options.agentCaip, readers, {
      feedbackUri: options.feedbackUri,
      lookupPurchaseNetwork: options.lookupPurchaseNetwork,
    });
    if (probe.kind === "not_found") {
      checks.tx_exists = "unknown";
      checks.to_matches_agent_payTo_or_wallet = proofTo ? (addressInPayTargets(proofTo, payTargets) ? "pass" : "unknown") : "unknown";
      checks.from_matches_client = "unknown";
      return { hadPayment: false, unreadable: true };
    }
    if (probe.kind === "unavailable") {
      checks.tx_exists = "unknown";
      checks.to_matches_agent_payTo_or_wallet = "unknown";
      checks.from_matches_client = "unknown";
      return { hadPayment: false, unreadable: true };
    }
    resolvedChain = probe.caip;
    classified = classifyPaymentNetwork(probe.caip);
    movement = probe.movement;
    sources.push({
      kind: "payment_chain",
      detail: `rollup_probe ${probe.caip} tx=${onchainTextForOutput(proof.txHash)}`,
    });
  } else {
    const networkRaw = proof.chain ?? (proof.chainId !== undefined ? networkFromChainId(proof.chainId) : ERC8004_CHECK_CHAIN);
    classified = classifyPaymentNetwork(networkRaw ?? ERC8004_CHECK_CHAIN);
    if (classified.kind !== "supported" || !isReadableTx(proof.txHash!, classified.network)) {
      checks.tx_exists = proof.txHash ? "unknown" : "fail";
      // 取引を読めない網では、申告の宛先だけで pass にせず、支払いも確かめていないと返す（証明の監査2 whitehat 中1・中2-B）。
      checks.to_matches_agent_payTo_or_wallet = "unknown";
      checks.from_matches_client = "unknown";
      return { hadPayment: false, unreadable: proof.txHash ? true : undefined };
    }
    movement = await readPaymentOnChain(classified.network, proof.txHash!, payerForRead, readers);
    sources.push({
      kind: "payment_chain",
      detail: `${classified.network.kind} tx=${onchainTextForOutput(proof.txHash)}`,
    });
  }

  if (classified.kind !== "supported") {
    checks.tx_exists = "unknown";
    return { hadPayment: false, resolvedChain };
  }

  paymentKind = classified.network.kind;

  if (movement.state === "not_found") checks.tx_exists = "fail";
  else if (movement.state === "confirmed") checks.tx_exists = "pass";
  else if (movement.state === "failed") checks.tx_exists = "fail";
  else checks.tx_exists = "unknown";

  checks.block_time = movement.block ? "pass" : movement.state === "confirmed" ? "unknown" : "unknown";

  checks.from_matches_client = triFromMatchesClient(client, movement.from);

  const recipient = classifyRecipient(
    movement.to,
    proofTo,
    paymentKind,
    (to) => addressInPayTargets(to, payTargets),
    payTargets,
  );
  checks.to_matches_agent_payTo_or_wallet = recipient === "unconfirmed" ? "unknown" : recipient;
  recipientUnconfirmed = recipient === "unconfirmed";

  checks.amount = comparePaymentAmount(proof.amount, movement.amount, paymentKind);

  // 2026-11-18: 代表の支払いが Base 以外（Arc・Arbitrum など）のとき、"USDC" の記号は Base の USDC ではなくその網の USDC と照らす。
  const declaredAsset = (proof.asset ?? proof.token ?? "").trim();
  const chainUsdc =
    classified.network.kind === "evm" ? (classified.network as { chain?: { usdc?: string } }).chain?.usdc ?? null : null;
  const expectedAsset = (
    /^0x[0-9a-fA-F]{40}$/.test(declaredAsset) ? declaredAsset : chainUsdc ?? (declaredAsset || BASE_USDC)
  ).toLowerCase();
  if (movement.asset) {
    checks.token = paymentAssetsMatch(expectedAsset, movement.asset, paymentKind) ? "pass" : "fail";
  }

  return { hadPayment: movement.state === "confirmed", resolvedChain, recipientUnconfirmed };
}

function networkFromChainId(chainId: number | string): string {
  if (typeof chainId === "string" && chainId.startsWith("eip155:")) return canonicalNetworkId(chainId);
  if (typeof chainId === "number") return `eip155:${chainId}`;
  return ERC8004_CHECK_CHAIN;
}

const EMPTY_LOG_HASH = `0x${"00".repeat(32)}` as import("viem").Hex;

function normalizeFindFeedbackLogResult(
  raw: FindFeedbackLogResult | FeedbackLogSlice | null,
): FindFeedbackLogResult {
  if (raw === null) return { kind: "not_found" };
  if (typeof raw === "object" && "kind" in raw) return raw;
  return { kind: "found", log: raw };
}

function logScanDeadlineResult(args: {
  chain: { caip: string };
  agentId: bigint;
  client: string;
  feedbackIndex: bigint;
  meta: Awaited<ReturnType<typeof readOnChainFeedbackMeta>>;
  sources: Erc8004CheckResult["sources"];
  deps?: Erc8004CheckDeps;
}): Erc8004CheckResult {
  const placeholder: FeedbackLogSlice = {
    clientAddress: args.client as import("viem").Address,
    feedbackIndex: args.feedbackIndex,
    value: args.meta.value,
    valueDecimals: args.meta.valueDecimals,
    tag1: args.meta.tag1,
    tag2: args.meta.tag2,
    endpoint: "",
    feedbackURI: "",
    feedbackHash: EMPTY_LOG_HASH,
    blockNumber: 0n,
    txHash: "0x" as import("viem").Hex,
  };
  return baseResult({
    verdict: "unreadable",
    unreadable_reason: "feedback_log_not_found_in_time",
    chain: args.chain,
    agentId: args.agentId,
    client: args.client,
    feedbackIndex: args.feedbackIndex,
    log: placeholder,
    meta: args.meta,
    proof: null,
    checks: { ...EMPTY_CHECKS },
    sources: args.sources,
    deps: args.deps,
  });
}

function baseResult(args: {
  verdict: Erc8004CheckVerdict;
  reasons?: import("./types").Erc8004CheckMismatchReason[];
  unreadable_reason?: import("./types").Erc8004CheckUnreadableReason;
  no_proof_reason?: import("./types").Erc8004CheckNoProofReason;
  chain: { caip: string };
  agentId: bigint;
  client: string;
  feedbackIndex: bigint;
  log: FeedbackLogSlice;
  meta: Awaited<ReturnType<typeof readOnChainFeedbackMeta>>;
  proof: ProofOfPayment | null;
  checks: Erc8004CheckChecks;
  sources: Erc8004CheckResult["sources"];
  deps?: Erc8004CheckDeps;
}): Erc8004CheckResult {
  return {
    verdict: args.verdict,
    ...(args.reasons?.length ? { reasons: args.reasons } : {}),
    ...(args.unreadable_reason ? { unreadable_reason: args.unreadable_reason } : {}),
    ...(args.no_proof_reason ? { no_proof_reason: args.no_proof_reason } : {}),
    chain: args.chain.caip,
    agentId: args.agentId.toString(),
    clientAddress: args.client,
    feedbackIndex: args.feedbackIndex.toString(),
    feedback: {
      value: args.meta.value.toString(),
      valueDecimals: args.meta.valueDecimals,
      tag1: onchainTextForOutput(args.meta.tag1 || args.log.tag1),
      tag2: onchainTextForOutput(args.meta.tag2 || args.log.tag2),
      isRevoked: args.meta.isRevoked,
      endpoint: onchainTextForOutput(args.log.endpoint),
      feedbackURI: onchainTextForOutput(args.log.feedbackURI),
      feedbackHash: args.log.feedbackHash,
    },
    proofOfPayment: proofOfPaymentForOutput(args.proof),
    checks: args.checks,
    sources: args.sources,
    as_of: (args.deps?.now ?? (() => new Date()))().toISOString(),
  };
}

/**
 * 2026-12-12 監査 F-02: tag1/tag2/endpoint/feedbackURI はチェーンに誰でも書ける文字列。
 * API と MCP（check_8004_agent）の出力に入るので、制御文字・書式文字を落とし、長さを切る。
 * 照合に使う元の値は変えず、出力の直前だけで使う。
 */
const ONCHAIN_TEXT_MAX_CHARS = 256;
export function onchainTextForOutput(raw: string | null | undefined): string {
  if (!raw) return "";
  const flat = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim();
  const cps = Array.from(flat);
  return cps.length > ONCHAIN_TEXT_MAX_CHARS ? cps.slice(0, ONCHAIN_TEXT_MAX_CHARS).join("").trimEnd() : flat;
}

/**
 * 2026-12-12 監査 M-1: proofOfPayment は feedbackURI の先のオフチェーン JSON（誰でも書ける）から作られる。
 * 文字列の欄だけを無害化して出力する。数値などはそのまま。照合には元の proof を使い続ける。
 */
export function proofOfPaymentForOutput(proof: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!proof) return null;
  return Object.fromEntries(
    Object.entries(proof).map(([k, v]) => [k, typeof v === "string" ? onchainTextForOutput(v) : v]),
  );
}

export function triStateOk(v: Erc8004CheckTriState): boolean {
  return v === "pass";
}

function comparePaymentAmount(
  proofAmount: string | number | undefined,
  movementAmount: string | null,
  paymentKind: PaymentNetworkKind,
): Erc8004CheckTriState {
  if (!proofAmount) return movementAmount ? "unknown" : "unknown";
  const proof = String(proofAmount);
  if (!movementAmount) return "unknown";
  if (proof === movementAmount) return "pass";
  if (paymentKind === "stellar") {
    const stroops = ledgerUnitsToExactStroops(proof);
    if (stroops !== null && stroops.toString() === movementAmount) return "pass";
  }
  return "fail";
}

function paymentAssetsMatch(expected: string, onChain: string, paymentKind: PaymentNetworkKind): boolean {
  const chain = onChain.toLowerCase();
  const want = expected.toLowerCase();
  if (chain === want || chain === BASE_USDC.toLowerCase()) return true;
  if (paymentKind === "stellar" && isStellarUsdcOnChain(chain) && (want === "usdc" || want.includes("usdc"))) return true;
  return false;
}

function isStellarUsdcOnChain(asset: string): boolean {
  const lower = asset.toLowerCase();
  return (
    lower.includes("usdc") &&
    (lower.includes(STELLAR_USDC_ISSUER.toLowerCase()) || lower.includes(STELLAR_USDC_SAC.toLowerCase()))
  );
}
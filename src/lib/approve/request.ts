import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";

type Db = NodePgDatabase<typeof schema>;
import { diagnoseLive } from "@/lib/diagnose/diagnose";
import type { CheckSellerDeps, CheckSellerFn } from "@/lib/mcp/check-seller-deps";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { APPROVAL_ACCEPT_MAX_BYTES, APPROVAL_NETWORK, APPROVE_PAGE_BASE } from "./constants";
import { nextAfterApprovalRequest, type ApprovalNextFields } from "./next-action";
import { expiresAtFrom, insertApprovalRequest, mintApprovalInsertSecrets, newApprovalId } from "./store";
import { acceptedForHeader, pickBasePayable, termsFromLiveAndCheck, withinOptionalMaxUsd } from "./terms";
import { pinnedAssetFor, usdAtomic } from "@/lib/diagnose/assets";
import { withinUserApprovalCap, type UserApprovalCap } from "./user-cap";

export const AGENT_PURPOSE_MAX_LEN = 280;

export type RequestPaymentApprovalInput = {
  url: string;
  method?: string;
  network?: string;
  max_amount_usd?: number;
  agent_purpose?: string;
  /** 利用者が接続の URL で決めた上限（J2 #8）。エージェントの入力からは来ない。 */
  user_cap?: UserApprovalCap;
};

export const USER_CAP_REFUSAL = {
  invalid: {
    ok: false as const,
    refused: true as const,
    reason: "The approval_max_usd value in the connection URL is not a positive USDC amount, so no approval was opened.",
    codes: ["invalid_user_approval_cap"],
  },
  above: {
    ok: false as const,
    refused: true as const,
    reason: "Amount is above the approval_max_usd cap set in the connection URL.",
    codes: ["amount_above_user_cap"],
  },
};

export type RequestPaymentApprovalResult =
  | ({
      ok: true;
      approval_id: string;
      approval_url: string;
      expires_at: string;
      poll: { tool: "get_payment_approval"; id: string };
      retrieval_token: string;
      status: "pending";
    } & ApprovalNextFields)
  | { ok: false; refused: true; reason: string; codes: string[] };

/** 試験で差し替える口（本番は既定のまま）。 */
export type RequestApprovalIo = {
  readLive: typeof diagnoseLive;
  insert: typeof insertApprovalRequest;
};

const DEFAULT_IO: RequestApprovalIo = { readLive: diagnoseLive, insert: insertApprovalRequest };

/** network の入力が Base 以外・読めないときの断り（url の道と query の道で同じ物を使う）。通すときは null。 */
export function approvalNetworkRefusal(
  network: string | undefined,
): { ok: false; refused: true; reason: string; codes: string[] } | null {
  const parsedNet = parseListingNetworkQuery(network ?? null);
  if (!parsedNet.ok) {
    return { ok: false, refused: true, reason: "Unrecognized network filter.", codes: ["invalid_network"] };
  }
  const pickNetwork = parsedNet.pickOpts.network ?? APPROVAL_NETWORK;
  if (pickNetwork !== APPROVAL_NETWORK) {
    return {
      ok: false,
      refused: true,
      reason: "Payment approval is supported only on Base (eip155:8453) USDC EIP-3009.",
      codes: ["unsupported_network"],
    };
  }
  return null;
}

function methodOf(method: string | undefined): "GET" | "POST" {
  return method?.toUpperCase() === "POST" ? "POST" : "GET";
}

export async function requestPaymentApproval(
  db: Db,
  deps: CheckSellerDeps,
  input: RequestPaymentApprovalInput,
  runCheckSeller: CheckSellerFn,
  io: RequestApprovalIo = DEFAULT_IO,
): Promise<RequestPaymentApprovalResult> {
  const userCap: UserApprovalCap = input.user_cap ?? { kind: "none" };
  if (userCap.kind === "invalid") return USER_CAP_REFUSAL.invalid;
  const url = input.url.trim();
  const method = methodOf(input.method);
  const parsedNet = parseListingNetworkQuery(input.network ?? null);
  const netRefusal = approvalNetworkRefusal(input.network);
  if (netRefusal || !parsedNet.ok) {
    return netRefusal ?? { ok: false, refused: true, reason: "Unrecognized network filter.", codes: ["invalid_network"] };
  }

  const seller = await runCheckSeller(deps, {
    url,
    method,
    ...(parsedNet.pickOpts.network ? { network: parsedNet.pickOpts.network } : {}),
  });

  const live = await io.readLive({ url, method });
  if (!live.ok) {
    return { ok: false, refused: true, reason: "Could not read a live 402 from this URL safely.", codes: ["unsafe_target"] };
  }
  if (live.body.http_status !== 402) {
    return {
      ok: false,
      refused: true,
      reason: "Live 402 did not yield payable Base USDC terms.",
      codes: ["live_402_not_payable"],
    };
  }

  const baseTerms = pickBasePayable(live.payableAccepts);
  if (!baseTerms) {
    return {
      ok: false,
      refused: true,
      reason: "Live 402 has no Base USDC accept at the verified price.",
      codes: ["no_base_accept"],
    };
  }

  const { accept, x402Version } = baseTerms;

  const terms = termsFromLiveAndCheck(seller, accept, x402Version, null);
  if ("reason" in terms) {
    return { ok: false, refused: true, reason: terms.reason, codes: terms.codes };
  }

  const accepted = acceptedForHeader(baseTerms);
  if (!accepted) {
    return {
      ok: false,
      refused: true,
      reason: `The Base USDC accept in the live 402 cannot be sent back to this seller in a payment header. It is larger than ${APPROVAL_ACCEPT_MAX_BYTES} bytes or has characters vet402 cannot store.`,
      codes: ["accept_not_returnable"],
    };
  }

  const pin = pinnedAssetFor(accept.network, accept.asset);
  const ledger = pin ? usdAtomic(accept.amount, pin.decimals) : null;
  if (ledger === null || !withinOptionalMaxUsd(ledger, input.max_amount_usd)) {
    return {
      ok: false,
      refused: true,
      reason: "Amount is above the requested max_amount_usd cap.",
      codes: ["amount_above_agent_cap"],
    };
  }
  if (!withinUserApprovalCap(ledger, userCap)) return USER_CAP_REFUSAL.above;

  let agentPurpose: string | null = null;
  if (input.agent_purpose !== undefined) {
    const trimmed = input.agent_purpose.trim();
    if (trimmed.length > AGENT_PURPOSE_MAX_LEN) {
      return {
        ok: false,
        refused: true,
        reason: "agent_purpose is too long.",
        codes: ["invalid_agent_purpose"],
      };
    }
    agentPurpose = trimmed.length > 0 ? trimmed : null;
  }

  const now = new Date();
  const expiresAt = expiresAtFrom(now);
  const id = newApprovalId();
  const secrets = mintApprovalInsertSecrets();

  await io.insert(db, {
    id,
    status: "pending",
    eip3009Nonce: secrets.eip3009Nonce,
    retrievalTokenSha256: secrets.retrievalTokenSha256,
    listingUrl: url,
    method,
    network: terms.network,
    asset: terms.asset,
    amount: terms.amount,
    payTo: terms.payTo.toLowerCase(),
    resource: { url },
    accepted,
    x402Version: terms.x402Version,
    recommendation: seller.recommendation,
    checkAsOf: seller.as_of ? new Date(seller.as_of) : null,
    expiresAt,
    agentPurpose,
  });

  return {
    ok: true,
    approval_id: id,
    approval_url: `${APPROVE_PAGE_BASE}/${id}`,
    expires_at: expiresAt.toISOString(),
    poll: { tool: "get_payment_approval", id },
    retrieval_token: secrets.retrievalToken,
    status: "pending",
    ...nextAfterApprovalRequest({ id, retrievalToken: secrets.retrievalToken }),
  };
}
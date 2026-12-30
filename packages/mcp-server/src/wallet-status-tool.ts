/**
 * wallet_status: what the wallet of this server holds and may still spend. Reading only. It signs nothing, takes no lock
 * and creates no file. The figures come from `@vet402/sdk/wallet`, the same functions as `npx vet402 wallet`.
 */
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { WalletStatus } from "@vet402/sdk/wallet";
import { MAX_PER_TX_USD_ENV, resolveMaxPerTxUsd } from "./ceiling.js";
import { PAYER_KEY_ENV, resolveEvmPayer, VIEM_INSTALL_HINT, WALLET_FILE_ENV } from "./payer.js";
import { PAYMENT_RPC_URL_ENV } from "./safe-pay-tool.js";
import { getSpendLedgerSetup, resolveSpendDirectory, resolveSpendRulesEnv } from "./spend-ledger-env.js";
import { spendInfraNotice, spendLedgerEarlyRefusal } from "./spend-ledger-notes.js";

const USD = z.string().nullable();

/** The fields of WalletStatus, and three that say whether this server can pay at all. */
const OUTPUT_SCHEMA = {
  payer_ready: z.boolean().describe("true when this server has a wallet and no setting of its owner stops every payment. It does not look at the balance"),
  reason: z.string().nullable().describe("Why payer_ready is false, as a code. null when it is true"),
  how_to_fix: z.string().nullable().describe("What the owner of the wallet can do about reason"),
  address: z.string().nullable().describe("The Base address of the wallet. null when no wallet is set up"),
  rails: z.array(
    z.object({
      network: z.literal("eip155:8453"),
      asset: z.literal("USDC"),
      address: z.string(),
      balance: USD.describe("USDC as a decimal. null when it could not be read, which does not mean zero"),
      balance_error: z.literal("rpc_unreadable").nullable(),
    }),
  ),
  limits: z.object({ per_payment_usd: USD, per_24h_usd: USD }),
  allowed_sellers: z
    .array(z.string())
    .nullable()
    .describe("null when every seller is allowed or seller limits could not be read. See problems for spend_rules_invalid"),
  used_24h_usd: USD.describe("Counted by the spending limits in the last 24 hours"),
  can_spend_usd: USD.describe("The smaller of the balance and what the limits leave. null when one of them could not be read"),
  unconfirmed: z
    .object({ count: z.number().int(), usd: z.string(), protect_count: z.number().int(), older_than_24h_usd: z.string() })
    .nullable()
    .describe("Payments whose result is not known yet. They may be paid or returned"),
  problems: z.array(z.string()).describe("A code for each value that could not be read or is not set"),
  notes: z.array(z.string()),
};

export const WALLET_STATUS_TOOL = {
  title: "Wallet status",
  description: [
    "Read the wallet this server pays with: Base address, USDC balance, spending limits, amount used in the last 24 hours,",
    "what can be spent now, and payments that are not confirmed yet. It signs nothing and changes nothing.",
    "A value that is null could not be read or is not set. It does not mean zero, and problems says which one it is.",
    "When payer_ready is false, reason and how_to_fix say what the owner of the wallet can do.",
    "Funds: USDC on Base only, sent to address.",
  ].join("\n"),
  inputSchema: {} as Record<string, never>,
  outputSchema: OUTPUT_SCHEMA,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

type Readiness = { payer_ready: boolean; reason: string | null; how_to_fix: string | null };
type WalletStatusOutput = Readiness & Omit<WalletStatus, "address"> & { address: string | null };

const READY: Readiness = { payer_ready: true, reason: null, how_to_fix: null };
const notReady = (reason: string, how_to_fix: string): Readiness => ({ payer_ready: false, reason, how_to_fix });

const NO_WALLET_FIX =
  "This server has no wallet, so it cannot pay. To create one with spending limits, run: cd ~ && npx -y vet402@latest setup. " +
  `To use a wallet file you have, set ${WALLET_FILE_ENV} to its full path in this server's env block.`;
const ENV_KEY_FIX = `${PAYER_KEY_ENV} is set, but no wallet could be made from it. It must be 0x and 64 hex digits. ${VIEM_INSTALL_HINT}`;

function answer(output: WalletStatusOutput, text: string): CallToolResult {
  const lead = output.payer_ready ? "" : `This server cannot pay now (${output.reason}). ${output.how_to_fix}`;
  return {
    content: [{ type: "text", text: [lead, text].filter(Boolean).join("\n\n") }],
    structuredContent: output,
  };
}

/** Problems with the rules or the ledger that stop every payment while spend rules apply. */
function blockingProblem(problems: string[]): string | undefined {
  return problems.find((code) =>
    ["spend_rules_missing", "spend_rules_invalid", "spend_rules_unreadable", "spend_ledger_unreadable", "spend_ledger_unwritable", "spend_ledger_busy"].includes(code),
  );
}

export async function runWalletStatusTool(deps: { env: Record<string, string | undefined>; fetch: typeof fetch }): Promise<CallToolResult> {
  const { env } = deps;
  const { signer, problem } = await resolveEvmPayer(env);
  if (signer === null) {
    const why =
      problem !== null
        ? notReady(problem.reason, problem.summary)
        : notReady("payer_not_configured", (env[PAYER_KEY_ENV]?.trim() ?? "") === "" ? NO_WALLET_FIX : ENV_KEY_FIX);
    return answer(
      {
        ...why,
        address: null,
        rails: [],
        limits: { per_payment_usd: null, per_24h_usd: null },
        allowed_sellers: null,
        used_24h_usd: null,
        can_spend_usd: null,
        unconfirmed: null,
        problems: [why.reason ?? "payer_not_configured"],
        notes: [],
      },
      "",
    );
  }

  const { formatWalletStatus, readWalletStatusForAddress, RULES_EXPIRED_NOTE } = await import("@vet402/sdk/wallet");
  const setup = await getSpendLedgerSetup(env);
  const rules = resolveSpendRulesEnv(env);
  const status = await readWalletStatusForAddress(signer.address as `0x${string}`, {
    rulesPath: rules.kind === "off" || rules.kind === "invalid" ? null : rules.path,
    rulesOptional: rules.kind === "default_optional",
    spendDir: resolveSpendDirectory(env),
    perPaymentCeilingUsd: resolveMaxPerTxUsd(undefined, env[MAX_PER_TX_USD_ENV]).ceiling,
    ...(env[PAYMENT_RPC_URL_ENV] ? { rpcUrl: env[PAYMENT_RPC_URL_ENV] } : {}),
    fetch: deps.fetch,
  });

  const early = spendLedgerEarlyRefusal(setup);
  // Without rules in effect a payment goes on when only the ledger fails. A missing rules file that was in use stops it.
  const blocking = setup.rulesActive || status.problems.includes("spend_rules_missing") ? blockingProblem(status.problems) : undefined;
  const readiness =
    early !== null
      ? notReady(early.reasonCode, early.summary)
      : blocking !== undefined
        ? notReady(blocking, spendInfraNotice(blocking) ?? "The owner sets the spending limits.")
        : status.notes.includes(RULES_EXPIRED_NOTE)
          ? notReady("spend_rules_expired", RULES_EXPIRED_NOTE)
          : [status.limits.per_payment_usd, status.limits.per_24h_usd].includes("0.00")
            ? notReady("spend_rules_zero", "A spending limit is $0.00, so no payment is signed. The owner sets the spending limits.")
            : READY;
  return answer({ ...readiness, ...status }, formatWalletStatus(status));
}

/**
 * Where this server remembers signed payments across restarts.
 *
 * An MCP client starts this server again for each session, so memory alone would forget a payment whose answer was
 * lost. Default: one owner-only file per unresolved payment in `~/.vet402/payments`. The files hold the public
 * facts of an authorization (nonce, payer, payee, amount, validity) and never a key or a signature.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { access, constants, mkdir } from "node:fs/promises";
import type { SafePayJournal } from "@vet402/sdk";

/** A directory, or `off` to remember payments in memory only. */
export const PAYMENT_JOURNAL_ENV = "VET402_PAYMENT_JOURNAL";

const journals = new Map<string, SafePayJournal>();

/**
 * Undefined when switched off. Nothing is loaded or created until a payment reads it, so a refused call does not load
 * the SDK. A directory the operator named must work, or the payment stops before the wallet signs. The default one
 * falls back to memory when it cannot be written.
 */
export function paymentJournalFromEnv(env: Record<string, string | undefined>): SafePayJournal | undefined {
  const named = env[PAYMENT_JOURNAL_ENV]?.trim() ?? "";
  if (/^(off|0|false|none)$/i.test(named)) return undefined;
  const dir = named !== "" ? named : join(homedir(), ".vet402", "payments");
  const known = journals.get(dir);
  if (known !== undefined) return known;
  let opened: Promise<SafePayJournal | null> | null = null;
  const open = async (): Promise<SafePayJournal | null> => {
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await access(dir, constants.W_OK);
    } catch {
      if (named === "") return null;
      throw new Error(`payment_journal_unwritable: ${PAYMENT_JOURNAL_ENV} names a directory this server cannot write to. Nothing was signed.`);
    }
    const { createFilePaymentJournal } = await import("@vet402/sdk");
    return createFilePaymentJournal(dir);
  };
  const files = (): Promise<SafePayJournal | null> => (opened ??= open());
  const journal: SafePayJournal = {
    get: async (key) => (await files())?.get(key) ?? null,
    put: async (key, record) => {
      await (await files())?.put(key, record);
    },
  };
  journals.set(dir, journal);
  return journal;
}

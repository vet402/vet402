// Integrity Terms 1.3 (effective when INTEGRITY_1_3_RELEASE is set). Public English only.
import { INTEGRITY_1_3_RELEASE, integrity13ActiveAt, type Integrity13Release } from "@/lib/decision/rules-version";
import { L1_CLIENT } from "@/lib/evidence/publishable";

const L1_USER_AGENT = `${L1_CLIENT} (+https://vet402.com/observatory/methodology)`;
import { methodLimitText } from "@/lib/decision/rules-text";

const REPO = "https://github.com/vet402/vet402/blob/main";

export type IntegrityTerm = {
  id: string;
  title: string;
  text: string;
  sources: readonly { label: string; href: string }[];
};

export function integrity13Active(
  at: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): boolean {
  return integrity13ActiveAt(at, release);
}

const USER_AGENT_SOURCES: IntegrityTerm["sources"] = [
  { label: "Methodology", href: "/observatory/methodology" },
  { label: "src/lib/observatory/l1-runner.ts", href: `${REPO}/src/lib/observatory/l1-runner.ts` },
  { label: "Blind purchase verification", href: `${REPO}/docs/observatory-blind-verification.md` },
];

export function integrityUserAgentTerm(
  at: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): Omit<IntegrityTerm, "id"> & { id: "user-agent" } {
  if (!integrity13Active(at, release)) {
    return {
      id: "user-agent",
      title: "vet402 buys under its own name",
      text: `Every paid purchase carries the User-Agent ${L1_USER_AGENT}. There is no rotation and no attempt to look like an ordinary buyer. ${methodLimitText(at, release)}`,
      sources: USER_AGENT_SOURCES.filter((s) => s.label !== "Blind purchase verification"),
    };
  }
  return {
    id: "user-agent",
    title: "How vet402 buys",
    text:
      `Most purchases carry the User-Agent ${L1_USER_AGENT} and are paid from wallets listed on /wallets. ` +
      "A share of purchases, set by a published parameter, is made from wallets that are not listed while in use, " +
      "so that a seller cannot recognise vet402 and answer it differently. " +
      "Each such purchase is recorded in the ledger on the day it is made, with a commitment to the payer and transaction, " +
      "and is included in that day's anchored root. " +
      "The payer and transaction themselves are published when the wallet is retired. " +
      "When a wallet is retired, every receipt it signed is published with the payer, transaction and salt, " +
      "so anyone can recompute the commitment and find the payment on chain. " +
      "Results from these purchases follow the same rules as all others. " +
      "These purchases do not carry the vet402 User-Agent while the wallet is in use. " +
      "The User-Agent is published with the wallet when it retires. " +
      "Blind purchase rows join past-day rollups only after the wallet retires. " +
      `Changed on ${(release?.effectiveAtUtc ?? "").slice(0, 10)}. See the changelog.`,
    sources: USER_AGENT_SOURCES,
  };
}
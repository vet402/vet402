// ============================================================
// IntegrityTerm、integrityTermsAt を export する。
// 入口: IntegrityTerm、integrityTermsAt。
// ============================================================
import { publishedDecisionRulesVersion } from "@/lib/decision/rules-text";
import { integrityUserAgentTerm } from "@/lib/integrity/integrity-copy";
import { LEGAL_TEXT_INTEGRITY_NO_PAID_RESULTS_EFFECTIVE_MS } from "@/lib/legal/document-dates";

const NO_PAID_RESULTS_LEGACY_TEXT =
  "No operator gets a different measurement, a suppressed result, or a softer word for the same finding. Partners are told this is not for sale, and being bought from more often is not for sale either. A decision is computed from the recorded measurements and the published rules.";
const NO_PAID_RESULTS_APPROVED_TEXT =
  "No operator gets a different judgment, a suppressed result, or a softer word for the same finding. How often vet402 buys from a host can differ: a seller plan has that host's re-test requests read first and adds the paid test described on the Trust page, and vet402 buys from four hosts at short intervals, as described on the Partners page. None of this changes how any purchase is judged or whether it is published.";

function noPaidResultsText(at: Date): string {
  return at.getTime() >= LEGAL_TEXT_INTEGRITY_NO_PAID_RESULTS_EFFECTIVE_MS
    ? NO_PAID_RESULTS_APPROVED_TEXT
    : NO_PAID_RESULTS_LEGACY_TEXT;
}

const REPO = "https://github.com/vet402/vet402/blob/main";

export type IntegrityTerm = {
  id: string;
  title: string;
  text: string;
  sources: readonly { label: string; href: string }[];
};

export function integrityTermsAt(at: Date = new Date()): readonly IntegrityTerm[] {
  const ua = integrityUserAgentTerm(at);
  const rulesVersion = publishedDecisionRulesVersion(at);
  return [
    {
      id: "no-paid-results",
      title: "A result is not for sale",
      text: noPaidResultsText(at),
      sources: [
        { label: "Methodology §8", href: "/observatory/methodology" },
        { label: "Design Partners §1", href: "/partners" },
        { label: "src/lib/decision/rules.ts", href: `${REPO}/src/lib/decision/rules.ts` },
      ],
    },
    {
      id: "published-rules",
      title: "Decisions follow the published rules",
      text: `Every decision carries rules_version (now ${rulesVersion}). The full text of those rules is published in llms-full.txt, and every reason code is listed with its effect. The rules text is built from the same constants the code applies, and scripts/gen-rules-text.ts writes it into public/llms-full-prose.txt, the file llms-full.txt includes.`,
      sources: [
        { label: "Reason codes", href: "/docs/api#reason-codes" },
        { label: "llms-full.txt", href: "/llms-full.txt" },
        { label: "src/lib/decision/rules-text.ts", href: `${REPO}/src/lib/decision/rules-text.ts` },
      ],
    },
  ua,
    {
      id: "corrections",
      title: "Changes are recorded, not hidden",
      text: "vet402 does not silently edit or remove a published result to look better. A correction is published with what was wrong and what changed. A purchase row that is held is kept in the ledger export with its held_reason, not removed. No code path deletes or edits rows of the correction log, though the table is not write protected against vet402 itself. Verified data protection requests are handled as the corrections page describes.",
      sources: [
        { label: "/corrections", href: "/corrections" },
        { label: "Corrections JSON", href: "/api/v1/observatory/corrections" },
        { label: "src/lib/observatory/delivery.ts", href: `${REPO}/src/lib/observatory/delivery.ts` },
      ],
    },
    {
      id: "anchors",
      title: "Sealed days are anchored on Base",
      text: "Each sealed day's root of the ledger is written to Base as a transaction from one signer, with calldata vet402-anchor:v1:<day>:<root>. A root that changes after its anchor no longer matches Base. The anchors API can recompute a day from the current rows and reports a mismatch if there is one.",
      sources: [
        { label: "Methodology: anchors", href: "/observatory/methodology#anchors" },
        { label: "Anchors JSON", href: "/api/v1/observatory/anchors" },
        { label: "Recompute a day", href: "/api/v1/observatory/anchors/day?day=2026-11-25&view=current" },
      ],
    },
    {
      id: "signatures",
      title: "Responses are signed with Ed25519",
      text: "Selected JSON responses carry a Vet402-Signature header, an Ed25519 signature over the path, a timestamp and the body. The signed routes are /api/v1/check, /api/v1/decision, /api/v1/find, /api/v1/observatory/state, /api/v1/observatory/anchors and /api/v1/delivery/sellers.json. The public key is published, so a third party can check later that a body came from vet402's key.",
      sources: [
        { label: "Signature spec", href: `${REPO}/docs/response-signatures.md` },
        { label: "Public keys", href: "/.well-known/vet402-keys.json" },
      ],
    },
  ];
}
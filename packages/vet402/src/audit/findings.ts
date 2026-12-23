// One file's text in, findings out. No file system and no network, so the local scan and vet402.com's
// GitHub repository check run the same rules through the same function.
import { ruleMeta, type AuditSeverity } from "./catalog.js";
import { purchaseEvidenceForRule } from "./purchase-evidence.js";
import { runSteps, scanFileSteps } from "./scan-file.js";

export type AuditFinding = {
  id: string;
  severity: AuditSeverity;
  file: string;
  line: number;
  excerpt: string;
  /** What a buyer or the seller sees when the rule is right about this line. */
  whatHappens: string;
  fix: string;
  learnMoreUrl: string;
  purchaseEvidence?: string;
};

export function findingsForText(relFile: string, text: string): AuditFinding[] {
  return findingsInFile(relFile, text).findings;
}

/** cut: a rule stopped at maxPerRule. longLines: a line was too long to be read to its end. */
export type FileFindings = { findings: AuditFinding[]; cut: boolean; longLines: boolean };

export function findingsInFile(relFile: string, text: string, maxPerRule = Infinity): FileFindings {
  return runSteps(findingsSteps(relFile, text, maxPerRule));
}

/** The same work in small steps, for a server that has others to serve. */
export function* findingsSteps(relFile: string, text: string, maxPerRule = Infinity): Generator<void, FileFindings, void> {
  const out: AuditFinding[] = [];
  const scan = yield* scanFileSteps(relFile, text, maxPerRule);
  for (const raw of scan.findings) {
    const meta = ruleMeta(raw.id);
    if (!meta) continue;
    const purchaseEvidence = purchaseEvidenceForRule(meta);
    out.push({
      id: meta.id,
      severity: meta.severity,
      file: relFile,
      line: raw.line,
      excerpt: raw.excerpt,
      whatHappens: meta.whatHappens,
      fix: meta.fix,
      learnMoreUrl: meta.learnMoreUrl,
      ...(purchaseEvidence ? { purchaseEvidence } : {}),
    });
  }
  return { findings: out, cut: scan.cut, longLines: scan.longLines };
}

export function compareFindings(a: AuditFinding, b: AuditFinding): number {
  return a.file === b.file ? a.line - b.line || a.id.localeCompare(b.id) : a.file.localeCompare(b.file);
}

const X402_MARK =
  /x402|payment-required|payment-signature|payment-response|x-payment|paymentMiddleware|maxAmountRequired|PaymentRequired|\bpayTo\b|\bpay_to\b/i;

/** True when the text has a word x402 code uses. A file without one is unlikely to be the receiving code. */
export function mentionsX402(text: string): boolean {
  return X402_MARK.test(text);
}

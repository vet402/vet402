import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { LintResult } from "../lint.js";
import { ruleMeta, type AuditSeverity } from "./catalog.js";
import { collectSourceFiles, type CollectSkip } from "./collect.js";
import { purchaseEvidenceForRule } from "./purchase-evidence.js";
import { scanFileContent } from "./scan-file.js";

export type AuditFinding = {
  id: string;
  severity: AuditSeverity;
  file: string;
  line: number;
  excerpt: string;
  fix: string;
  learnMoreUrl: string;
  purchaseEvidence?: string;
};

export type AuditResult = {
  path: string;
  filesScanned: number;
  skipped: CollectSkip[];
  findings: AuditFinding[];
  live: LintResult | null;
  liveUrl: string | null;
};

export type AuditOptions = {
  path: string;
  liveUrl?: string;
  lint?: (opts: { url: string }) => Promise<LintResult>;
};

function toFinding(relFile: string, raw: { id: string; line: number; excerpt: string }): AuditFinding | null {
  const meta = ruleMeta(raw.id);
  if (!meta) return null;
  const purchaseEvidence = purchaseEvidenceForRule(meta);
  return {
    id: meta.id,
    severity: meta.severity,
    file: relFile,
    line: raw.line,
    excerpt: raw.excerpt,
    fix: meta.fix,
    learnMoreUrl: meta.learnMoreUrl,
    ...(purchaseEvidence ? { purchaseEvidence } : {}),
  };
}

export function auditExitCode(findings: readonly AuditFinding[]): number {
  return findings.some((f) => f.severity === "high") ? 1 : 0;
}

export function renderAuditTable(result: AuditResult): string {
  const lines: string[] = [];
  lines.push(`vet402 audit  ${result.path}`);
  lines.push(`files scanned: ${result.filesScanned}`);
  if (result.skipped.length > 0) {
    lines.push(`skipped paths: ${result.skipped.length}`);
    lines.push("");
    lines.push("path | reason");
    for (const s of result.skipped) {
      lines.push(`${s.rel} | ${s.reason}`);
    }
  }
  if (result.findings.length === 0) {
    lines.push("no static findings");
  } else {
    lines.push("");
    lines.push("id | severity | file:line | fix");
    for (const f of result.findings) {
      const tail = f.purchaseEvidence ? `${f.fix} (${f.purchaseEvidence})` : f.fix;
      lines.push(`${f.id} | ${f.severity} | ${f.file}:${f.line} | ${tail}`);
    }
  }
  if (result.live && result.liveUrl) {
    lines.push("");
    lines.push(`live lint  ${result.liveUrl}`);
    lines.push(`verdict: ${result.live.verdict}`);
    if (result.live.reasonCodes.length > 0) lines.push(`reasons: ${result.live.reasonCodes.join(", ")}`);
    if (result.live.failReason) lines.push(`detail: ${result.live.failReason}`);
  }
  return lines.join("\n");
}

export async function audit(opts: AuditOptions): Promise<AuditResult> {
  const root = resolve(opts.path);
  const { files, skipped } = collectSourceFiles(root);
  const findings: AuditFinding[] = [];

  for (const abs of files) {
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const rel = relative(root, abs) || abs;
    for (const raw of scanFileContent(rel, text)) {
      const f = toFinding(rel, raw);
      if (f) findings.push(f);
    }
  }

  findings.sort((a, b) =>
    a.file === b.file ? a.line - b.line || a.id.localeCompare(b.id) : a.file.localeCompare(b.file),
  );

  let live: LintResult | null = null;
  const liveUrl = opts.liveUrl ?? null;
  if (liveUrl && opts.lint) {
    live = await opts.lint({ url: liveUrl });
  }

  return {
    path: root,
    filesScanned: files.length,
    skipped,
    findings,
    live,
    liveUrl,
  };
}
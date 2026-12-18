import type { AuditFinding, AuditResult } from "./run.js";
import { legacyPricingRuleId, ruleMeta } from "./catalog.js";
import { purchaseEvidenceForRule } from "./purchase-evidence.js";

type SarifLog = {
  $schema: string;
  version: "2.1.0";
  runs: Array<{
    tool: { driver: { name: string; version: string; informationUri: string; rules: SarifRule[] } };
    results: SarifResult[];
  }>;
};

type SarifRule = {
  id: string;
  deprecatedIds?: string[];
  shortDescription: { text: string };
  fullDescription?: { text: string };
  helpUri?: string;
  defaultConfiguration: { level: "error" | "warning" | "note" };
};

const PRICING_SUCCESSORS = new Set(["payto_from_request", "price_from_request"]);
const LEGACY_PRICING = legacyPricingRuleId();

function sarifFindingsWithLegacyAliases(findings: readonly AuditFinding[]): AuditFinding[] {
  const out = [...findings];
  const legacyLines = new Set<string>();
  for (const f of findings) {
    if (!PRICING_SUCCESSORS.has(f.id)) continue;
    const key = `${f.file}:${f.line}`;
    if (legacyLines.has(key)) continue;
    legacyLines.add(key);
    const meta = ruleMeta(LEGACY_PRICING);
    if (!meta) continue;
    out.push({
      id: LEGACY_PRICING,
      severity: meta.severity,
      file: f.file,
      line: f.line,
      excerpt: f.excerpt,
      fix: meta.fix,
      learnMoreUrl: meta.learnMoreUrl,
      ...(f.purchaseEvidence ? { purchaseEvidence: f.purchaseEvidence } : {}),
    });
  }
  out.sort((a, b) =>
    a.file === b.file ? a.line - b.line || a.id.localeCompare(b.id) : a.file.localeCompare(b.file),
  );
  return out;
}

function buildSarifRules(findings: readonly AuditFinding[]): SarifRule[] {
  const ruleIds = new Set(findings.map((f) => f.id));
  if ([...ruleIds].some((id) => PRICING_SUCCESSORS.has(id))) ruleIds.add(LEGACY_PRICING);

  return [...ruleIds].map((id) => {
    const meta = ruleMeta(id);
    const evidence = meta ? purchaseEvidenceForRule(meta) : undefined;
    const text = meta?.fix ?? id;
    const deprecatedIds =
      id === "payto_from_request" || id === "price_from_request" ? [LEGACY_PRICING] : undefined;
    return {
      id,
      ...(deprecatedIds ? { deprecatedIds } : {}),
      shortDescription: { text },
      ...(evidence ? { fullDescription: { text: `${text} ${evidence}` } } : {}),
      helpUri: meta?.learnMoreUrl,
      defaultConfiguration: { level: meta ? ruleLevel(meta.severity) : "warning" },
    };
  });
}

type SarifResult = {
  ruleId: string;
  level: "error" | "warning" | "note";
  message: { text: string };
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string };
      region: { startLine: number };
    };
  }>;
};

const SEVERITY_LEVEL: Record<AuditFinding["severity"], SarifResult["level"]> = {
  high: "error",
  medium: "warning",
  low: "note",
};

function ruleLevel(sev: AuditFinding["severity"]): SarifRule["defaultConfiguration"]["level"] {
  return SEVERITY_LEVEL[sev];
}

export function renderAuditSarif(result: AuditResult, toolVersion = "0.0.0"): string {
  const findings = sarifFindingsWithLegacyAliases(result.findings);
  const rules = buildSarifRules(findings);

  const results: SarifResult[] = findings.map((f) => {
    const bits = [f.fix];
    if (f.purchaseEvidence) bits.push(f.purchaseEvidence);
    return {
      ruleId: f.id,
      level: SEVERITY_LEVEL[f.severity],
      message: { text: bits.join(" ") },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: f.file },
            region: { startLine: f.line },
          },
        },
      ],
    };
  });

  const log: SarifLog = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "vet402",
            version: toolVersion,
            informationUri: "https://vet402.com/docs/seller-ci",
            rules,
          },
        },
        results,
      },
    ],
  };

  return `${JSON.stringify(log, null, 2)}\n`;
}
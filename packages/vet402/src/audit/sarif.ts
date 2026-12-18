import type { AuditFinding, AuditResult } from "./run.js";
import { ruleMeta } from "./catalog.js";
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
  shortDescription: { text: string };
  fullDescription?: { text: string };
  helpUri?: string;
  defaultConfiguration: { level: "error" | "warning" | "note" };
};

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
  const ruleIds = [...new Set(result.findings.map((f) => f.id))];
  const rules: SarifRule[] = ruleIds.map((id) => {
    const meta = ruleMeta(id);
    const evidence = meta ? purchaseEvidenceForRule(meta) : undefined;
    const text = meta?.fix ?? id;
    return {
      id,
      shortDescription: { text },
      ...(evidence ? { fullDescription: { text: `${text} ${evidence}` } } : {}),
      helpUri: meta?.learnMoreUrl,
      defaultConfiguration: { level: meta ? ruleLevel(meta.severity) : "warning" },
    };
  });

  const results: SarifResult[] = result.findings.map((f) => {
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
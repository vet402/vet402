import { ruleMeta } from "./catalog.js";
import { purchaseEvidenceForRule } from "./purchase-evidence.js";
const SEVERITY_LEVEL = {
    high: "error",
    medium: "warning",
    low: "note",
};
function ruleLevel(sev) {
    return SEVERITY_LEVEL[sev];
}
export function renderAuditSarif(result, toolVersion = "0.0.0") {
    const ruleIds = [...new Set(result.findings.map((f) => f.id))];
    const rules = ruleIds.map((id) => {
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
    const results = result.findings.map((f) => {
        const bits = [f.fix];
        if (f.purchaseEvidence)
            bits.push(f.purchaseEvidence);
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
    const log = {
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

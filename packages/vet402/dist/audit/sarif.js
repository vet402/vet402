import { legacyPricingRuleId, ruleMeta } from "./catalog.js";
import { purchaseEvidenceForRule } from "./purchase-evidence.js";
const PRICING_SUCCESSORS = new Set(["payto_from_request", "price_from_request"]);
const LEGACY_PRICING = legacyPricingRuleId();
function buildSarifRules(findings) {
    const ruleIds = new Set(findings.map((f) => f.id));
    return [...ruleIds].map((id) => {
        const meta = ruleMeta(id);
        const evidence = meta ? purchaseEvidenceForRule(meta) : undefined;
        const text = meta?.fix ?? id;
        const deprecatedIds = id === "payto_from_request" || id === "price_from_request" ? [LEGACY_PRICING] : undefined;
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
const SEVERITY_LEVEL = {
    high: "error",
    medium: "warning",
    low: "note",
};
function ruleLevel(sev) {
    return SEVERITY_LEVEL[sev];
}
export function renderAuditSarif(result, toolVersion = "0.0.0") {
    const findings = result.findings;
    const rules = buildSarifRules(findings);
    const results = findings.map((f) => {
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

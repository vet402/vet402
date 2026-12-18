import { legacyPricingRuleId, ruleMeta } from "./catalog.js";
import { purchaseEvidenceForRule } from "./purchase-evidence.js";
const PRICING_SUCCESSORS = new Set(["payto_from_request", "price_from_request"]);
const LEGACY_PRICING = legacyPricingRuleId();
function sarifFindingsWithLegacyAliases(findings) {
    const out = [...findings];
    const legacyLines = new Set();
    for (const f of findings) {
        if (!PRICING_SUCCESSORS.has(f.id))
            continue;
        const key = `${f.file}:${f.line}`;
        if (legacyLines.has(key))
            continue;
        legacyLines.add(key);
        const meta = ruleMeta(LEGACY_PRICING);
        if (!meta)
            continue;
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
    out.sort((a, b) => a.file === b.file ? a.line - b.line || a.id.localeCompare(b.id) : a.file.localeCompare(b.file));
    return out;
}
function buildSarifRules(findings) {
    const ruleIds = new Set(findings.map((f) => f.id));
    if ([...ruleIds].some((id) => PRICING_SUCCESSORS.has(id)))
        ruleIds.add(LEGACY_PRICING);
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
    const findings = sarifFindingsWithLegacyAliases(result.findings);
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

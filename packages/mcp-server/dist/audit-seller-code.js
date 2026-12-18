import { audit, auditExitCode, renderAuditTable } from "vet402";
export async function runAuditSellerCode(input) {
    const result = await audit({
        path: input.path,
        liveUrl: input.liveUrl,
        lint: input.lint,
    });
    return {
        exitCode: auditExitCode(result.findings),
        result,
        text: renderAuditTable(result),
    };
}

import { resolve } from "node:path";
import { audit, auditExitCode, renderAuditTable } from "vet402";
/** The folder the AI app started this server in, when the entry of `vet402 setup` moved the process to an empty one. */
export const START_DIR_ENV = "VET402_START_DIR";
export async function runAuditSellerCode(input) {
    const result = await audit({
        path: resolve(input.startDir || ".", input.path),
        liveUrl: input.liveUrl,
        lint: input.lint,
    });
    return {
        exitCode: auditExitCode(result.findings),
        result,
        text: renderAuditTable(result),
    };
}

import { resolve } from "node:path";
import { audit, auditExitCode, renderAuditTable, type AuditResult, type LintResult } from "vet402";

/** The folder the AI app started this server in, when the entry of `vet402 setup` moved the process to an empty one. */
export const START_DIR_ENV = "VET402_START_DIR";

export type AuditSellerCodeInput = {
  path: string;
  /** Where a relative path starts. Default: the folder of this process. */
  startDir?: string;
  liveUrl?: string;
  lint?: (opts: { url: string }) => Promise<LintResult>;
};

export async function runAuditSellerCode(input: AuditSellerCodeInput): Promise<{
  exitCode: number;
  result: AuditResult;
  text: string;
}> {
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
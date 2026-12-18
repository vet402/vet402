import { audit, auditExitCode, renderAuditTable, type AuditResult, type LintResult } from "vet402";

export type AuditSellerCodeInput = {
  path: string;
  liveUrl?: string;
  lint?: (opts: { url: string }) => Promise<LintResult>;
};

export async function runAuditSellerCode(input: AuditSellerCodeInput): Promise<{
  exitCode: number;
  result: AuditResult;
  text: string;
}> {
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
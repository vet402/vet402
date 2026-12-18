// vet402: one package for both sides of an x402 payment.
//   import { check } from "vet402";          read what vet402 saw when it paid a URL
//   import { payOrRefuse } from "vet402/buyer";   everything in @vet402/sdk, plus check
//   import { createTrustGate } from "vet402/seller"; everything in @vet402/middleware
export {
  check,
  DEFAULT_API_URL,
  RECORD_URL_BASE,
  type CheckOptions,
  type CheckResult,
  type CheckFound,
  type CheckUnknown,
  type VerifiedTerms,
} from "./check.js";
export {
  lint,
  lintExitCode,
  lintReasonCodes,
  SELLER_LINT_BODY_CAP_BYTES,
  SELLER_LINT_TIMEOUT_MS,
  type LintOptions,
  type LintDeclaration,
  type LintResult,
  type LintDialect,
} from "./lint.js";
export {
  audit,
  auditExitCode,
  renderAuditTable,
  AUDIT_RULES,
  scanFileContent,
  collectSourceFiles,
  type AuditFinding,
  type AuditOptions,
  type AuditResult,
  type AuditRuleMeta,
  type AuditSeverity,
} from "./audit.js";

/** Frozen BRIDGE constants (types.ts 2.0.0 — do not edit without contract bump). */
export const BRIDGE = {
  trustPath: "/api/v1/protect-bridge/trust",
  outcomesPath: "/api/v1/protect-bridge/outcomes",
  declarationsPath: "/api/v1/protect-bridge/declarations",
  declarationEvaluatePath: "/api/v1/protect-bridge/declaration-evaluate",
  agreedTermsEvaluatePath: "/api/v1/protect-bridge/agreed-terms-evaluate",
  readTimeoutMs: 2000,
  writeTimeoutMs: 5000,
  readRateLimitPerMinute: 600,
  writeRateLimitPerMinute: 120,
  outboxMaxAgeHours: 72,
  trustTtlMaxSeconds: 3600,
  unknownSellerBudgetMax: 1_000_000n,
} as const;
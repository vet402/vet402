/**
 * Whether the installed @vet402/sdk can hold payments until MCP acknowledges delivery.
 */
let cached: boolean | undefined;

export async function sdkCanHold(): Promise<boolean> {
  if (cached !== undefined) return cached;
  try {
    const sdk = (await import("@vet402/sdk")) as Record<string, unknown>;
    cached =
      typeof sdk.acknowledgePayment === "function" && typeof sdk.recordAnswerSavedPath === "function";
  } catch {
    cached = false;
  }
  return cached;
}

/** MCP payment tools pass holdUntilAcknowledged only when the installed SDK supports ack. */
export async function mcpHoldUntilAcknowledged(): Promise<boolean> {
  return sdkCanHold();
}

export type AcknowledgeSdk = {
  acknowledgePayment: (input: {
    nonce: string;
    paymentJournal?: unknown;
    spendLedger?: unknown;
  }) => Promise<boolean>;
  recordAnswerSavedPath: (input: {
    nonce: string;
    path: string;
    paymentJournal?: unknown;
    spendLedger?: unknown;
  }) => Promise<boolean>;
};

export async function loadAcknowledgeSdk(): Promise<AcknowledgeSdk | null> {
  if (!(await sdkCanHold())) return null;
  const sdk = (await import("@vet402/sdk")) as Record<string, unknown>;
  return {
    acknowledgePayment: sdk.acknowledgePayment as AcknowledgeSdk["acknowledgePayment"],
    recordAnswerSavedPath: sdk.recordAnswerSavedPath as AcknowledgeSdk["recordAnswerSavedPath"],
  };
}

/** Test-only: reset memoized capability probe. */
export function resetSdkCanHoldForTests(): void {
  cached = undefined;
}
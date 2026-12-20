// ブラウザ拒否台帳を一度でも ready と見たかを、handler と pg store で共有する。
let browserRefusedReadyAt: number | null = null;

export function markSellerPlanBrowserRefusedReady(nowMs: number): void {
  browserRefusedReadyAt = nowMs;
}

export function resetSellerPlanBrowserRefusedReady(): void {
  browserRefusedReadyAt = null;
}

export function sellerPlanBrowserRefusedLedgerHasBeenReady(): boolean {
  return browserRefusedReadyAt !== null;
}

export function sellerPlanBrowserRefusedReadyAt(): number | null {
  return browserRefusedReadyAt;
}

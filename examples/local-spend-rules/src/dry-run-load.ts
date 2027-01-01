import { readFileSync } from "node:fs";

export async function loadPaymentRequired(target: string): Promise<{ paymentRequired: unknown; headers: Headers } | null> {
  if (target.startsWith("http://") || target.startsWith("https://")) {
    const res = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!res || res.status !== 402) return null;
    const body: unknown = await res.json().catch(() => undefined);
    return { paymentRequired: body, headers: res.headers };
  }
  try {
    const text = readFileSync(target, "utf8");
    const body: unknown = JSON.parse(text);
    return { paymentRequired: body, headers: new Headers() };
  } catch {
    return null;
  }
}
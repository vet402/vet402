// ============================================================
// 要求ごとの「鍵の照合の結果」（2026-12-14）。authenticateApiRequest（guard.ts）が照合のたびに書き、
// withKeyedUsage（client-usage-keyed.ts）が応答を返す時点で読む。ルートの中身は変えずに、鍵つきの 2xx を数えるため。
// 値は鍵の内部 id（有効な鍵）か null（照合したが有効な鍵ではない）。鍵の値・ハッシュは持たない。
// WeakMap なので要求が捨てられれば消える（要求の間で共有しない）。
// ============================================================

const results = new WeakMap<Request, string | null>();

export function markKeyedRequest(request: Request, apiKeyId: string | null): void {
  try {
    results.set(request, apiKeyId);
  } catch {
    // 印を付けられなくても認証の答えは変えない
  }
}

/** 照合していなければ undefined、照合して有効な鍵でなければ null。 */
export function keyedRequestResult(request: Request): string | null | undefined {
  return results.get(request);
}

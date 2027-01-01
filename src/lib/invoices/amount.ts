// 支払いの頁の額の読み書き。画面とサーバーが同じ物を使う。

/** "12.5" のような USDC の額を最小単位にする。0 より大きく 100000 以下、小数は 6 桁まで。読めなければ null。 */
export function usdcAtomic(amount: string): bigint | null {
  if (amount.length > 20 || !/^(0|[1-9]\d*)(\.\d{1,6})?$/.test(amount)) return null;
  const [whole, frac = ""] = amount.split(".");
  const atomic = BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
  return atomic > 0n && atomic <= 100_000_000_000n ? atomic : null;
}

/** 丸めずに書く（小数は 2〜6 桁）。払う額を見せる所は全部これ。 */
export function exactUsdc(atomic: string | bigint): string {
  const n = BigInt(atomic);
  const frac = (n % 1_000_000n).toString().padStart(6, "0").replace(/0{1,4}$/, "");
  return `${n / 1_000_000n}.${frac}`;
}

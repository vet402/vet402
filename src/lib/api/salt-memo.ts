// ============================================================
// 匿名の呼び手を数える salt（週の salt・日の salt）を、プロセスの中で覚える小さな表（2026-12-22 費用の第2段 P3）。
//
// salt の行は鍵（週・日）ごとに 1 回だけ作られ（ON CONFLICT DO NOTHING）、その鍵の間は変わらない。覚えるのは DB から
// 読んだ値だけなので、どのプロセスも同じ値を使う。鍵は db ごとに分ける（試験の偽の DB の値を取り違えない）。
// 古い鍵から捨て、max 個までしか持たない（日の salt は消えた後にプロセスに残さない）。
// ============================================================
export class SaltMemo {
  private readonly byDb = new WeakMap<object, Map<string, string>>();

  constructor(private readonly max: number) {}

  get(db: object, key: string): string | undefined {
    return this.byDb.get(db)?.get(key);
  }

  set(db: object, key: string, salt: string): void {
    let m = this.byDb.get(db);
    if (!m) {
      m = new Map();
      this.byDb.set(db, m);
    }
    m.delete(key);
    m.set(key, salt);
    while (m.size > this.max) m.delete(m.keys().next().value as string);
  }

  /** minKey より前の鍵を捨てる（鍵は YYYY-MM-DD の文字列なので文字列の比較で前後が決まる）。 */
  dropBefore(db: object, minKey: string): void {
    const m = this.byDb.get(db);
    if (!m) return;
    for (const k of [...m.keys()]) if (k < minKey) m.delete(k);
  }

  keys(db: object): string[] {
    return [...(this.byDb.get(db)?.keys() ?? [])];
  }
}

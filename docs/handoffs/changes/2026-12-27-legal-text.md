## 2026-12-27 規約の文を今の売り物に合わせる

- **何を**: オーナー承認済み draft（2026-12-26）の英文を、Trust・Integrity・Partners・Legal Notice・Terms・Privacy・Pricing・FAQ・売り手プランの支払い UI・402 description に一字どおり反映。terms / privacy / notice の改訂日を 2026-12-27 に更新。
- **写し**: `docs/claims.yaml`、`tests/legal-text-1226.test.ts`（各段落の存在と旧文の除去）、`trust-page.test.ts`（中立性の段落）。
- **確かめ方**: `npx tsc --noEmit`、関係する `env -u DATABASE_URL npx tsx --test --test-concurrency=2 --test-force-exit`（legal-text-1226 一式と完了条件の試験一覧）。
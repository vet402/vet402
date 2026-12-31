## 2026-12-31 プライバシーに利用計測の説明を足す

- **何を**: オーナー承認済み（2026-12-31 18:29「全部する」）の EVENING_FINAL.md §7 の英文を `src/app/legal/privacy/page.tsx` に一字どおり反映。支払い証明の RPC 記述と BNB dataseed / Arbitrum / Avalanche の末尾 1 文を合わせる。改訂日は privacy だけ 2026-12-31（`LEGAL_PRIVACY_REVISION_DAY`）。`decision_log_entries`（§1）は土台に既にあり、入れ直していない。
- **写し**: `docs/claims.yaml`（funnel・site_events・週次件数の引用）、`tests/privacy-usage-1231.test.ts`、`src/lib/kpi/entry-counts.ts` の注釈。
- **確かめ方**: 合格条件どおり `npx tsc --noEmit`、`npx eslint --quiet`（触ったファイル）、`env -u DATABASE_URL python3 …/memcap.py -- npx tsx --test --test-concurrency=2 --test-force-exit tests/privacy-usage-1231.test.ts tests/funnel-events-privacy.test.ts tests/claims-registry.test.ts`、其の他 `legal-r4-disclosures.test.ts`・`site-events.test.ts`、`npm run -s listings:check`。
- 探す答え（find）で、同じ URL の2つの掲載が同点の時、DB の返す順で選ぶ方が変わっていた。払う網で届いた掲載を先に、次に掲載の id で決める。試験は tests/find-tie-order-1231.test.ts。

## 2026-12-07 プライバシーポリシーに、配布物ごとの鍵つき・有料の数と waitlist の utm_source を書き足す

- **何を**: `/legal/privacy` に、`client_usage_keyed_daily`・`client_usage_paid_daily`・`api_key_entry`（`scripts/sql/2026-12-07-client-usage-keyed-paid.sql`）の列と、週の表 `/api/v1/usage/weekly` を足した。保存期間は既存の `client_usage_daily`・`decision_usage_daily` に合わせて「期限なし」。`api_key_entry` は鍵の内部 id を持つので、鍵か口座を消すときに一緒に消すと書き、`docs/operations/account-deletion.md` の 2 つの SQL に `DELETE FROM api_key_entry` を足した。waitlist の項に `utm_source`（`[A-Za-z0-9_-]{1,64}`・note の見出し行・115d0f67）を足した。改訂日を 2026-12-07 にした。
- **なぜ**: 12/07 に本番に入った記録を、公開の方針に書かずに持たないため（オーナー承認 2026-12-07 14:48）。
- **影響**: 新しい目的・第三者提供は無い。`tests/client-usage-keyed.test.ts` が足した文と公開英語の規則を、`tests/decision-usage.pg.test.ts` が口座削除の手順で `api_key_entry` が消えることを確かめる。

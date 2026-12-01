## 2026-12-02 q06: 新規登録から最初の鍵付き API 呼び出しまでの手順を短くする

- **何を**: (1) `src/lib/docs/signup-first-call.ts` で発行直後用 curl（鍵をヘッダに埋め込んだ `GET /payees/…/score`）を共通化。(2) `/signup` 成功画面を「curl を1本コピーして実行」に寄せ、鍵なしで足りる decision 例や Billing・keys・payee への分岐を削減。(3) `/docs/api` の Quickstart に「2. Score a wallet with an API key」（`$VET402_API_KEY` + `/signup` リンク）を追加。(4) ダッシュボード初回ガイドのサンプル payee を同定数に統一。(5) `tests/signup-funnel-q06.test.ts` で手順数・WO-2 文言・docs 位置を固定。関連既存試験を更新。
- **なぜ**: 発行後の最初の呼び出しが decision（鍵不要）向けで、鍵付き score lookup までに余分な頁遷移とリンクがあった。
- **手順（変更後）**: `/signup` で email・同意・送信 → 成功画面で curl を1回コピー → ターミナルで実行（計5ユーザー操作。鍵の手入力やダッシュボード経由は不要）。
- **WO-2**: `keylessDailySuccessFragment` と `signupKeylessDailyLine` の置き方は維持。成功画面の説明は「seller check / decision は鍵なし」「score lookup は月次枠」を併記。
- **試験**: `npx tsc --noEmit` exit 0、`env -u DATABASE_URL -u POSTGRES_URL npm test` fail 0、`npx tsx --test tests/signup-funnel-q06.test.ts` fail 0。
- **残り**: ダッシュボードの FirstCallGuide は引き続き `$API_KEY` プレースホルダ（鍵は signup で一度だけ表示のため）。招待コード必須環境では手順+1は未短縮。
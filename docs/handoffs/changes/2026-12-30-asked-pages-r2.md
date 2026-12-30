## 2026-12-30 四問いの頁 R2（答え・短い curl・表が先頭 1,200 字）

**何を**: 四枚とも先頭を「1〜2 文の答え → 打つ 1 行（402 プローブまたは Base の authorizationState curl）→ 結果の表 → Related リンク」にし、長い台本は「Steps in detail」または「Full check」以下へ。公開コマンドから `User-Agent: kizuna-pages` を削除。timeout / still-402 の頭の curl は本番 RPC で使用済み・未使用 nonce を確認済みの値。claude-cursor は鍵の言い方を修正し、既存鍵の import は `/docs/wallet#existing-key` へ。

**なぜ**: 名前を知らない AI が最初の 1,200 字だけで答えと次の手が分かるようにする（vet402_week の形）。

**影響**: `AUTHORIZATION_STATE_HEAD_*` を `commands.ts` に追加。`asked-pages-head.ts` で表と関連リンクを共有。`MoneyCheck` は見出しを差し替え可能。台本（`AUTHORIZATION_CHECK` 等）の中身は変えていない。

**試験**: `tests/asked-pages.test.ts`（1,200 字・kizuna 無し・表）。`reach-pages` の check-a-seller / still-402 期待を更新。変異: `TIMED_OUT.path` の差し替えで `asked-pages` が落ちることを確認。
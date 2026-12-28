## 2026-12-28 払った後の答えの先頭に要約を置く（after-pay・check_after_payment）

**何を**
- 共用の型 `src/lib/answer-summary/summary.ts`: `{answer, do, next, money, record}`。払う前（check・decision・find）でも同じ骨組みで使う。先頭の3つ（answer・do・next）だけ読めば動ける並びにした。
- POST /api/v1/after-pay と MCP check_after_payment の答えの先頭に `summary`。503 と MCP の読み取り失敗にも付ける。
- `null_reasons`（null の欄ごとの理由: none_found・not_looked_up・could_not_read・could_not_tell）、`payee.declared_pay_tos_on_paid_network`、`delivery.about`（vet402 自身の過去の購入だという1文）。
- diagnose に `accept_note`（recommended_accept と quoted_accept の違い）。
- after-pay の答え全体に 14 秒の上限。読み終わった分だけで答える。受取先の照合が終わらない時は返金の根拠を作らない。
- 既存の欄の名前と意味はそのまま。payment-proof の答えは同じ。refund-basis は欄が同じで、`statement` の文は、複数送金と XRPL の額が読めない場面で変わる。

**「払い直してよい」と言う条件**
次の3つを同じブロックで読めた時だけ: 署名が未使用、ブロック時刻が期限を過ぎた、その署名の取引が確定した範囲に無い。
after-pay は取引の番号から始まり、署名の番号と期限を持たない。だから、この答えは「払い直してよい」とは言わない。

| 場面 | do | お金 |
|---|---|---|
| 受取先が一致（額が記録と同じ・多い・少ない・記録なし） | do_not_pay_again | yes |
| 前の受取先・受取先が違う・その網の宣言が無い・宣言なし・掲載なし・複数の出品 | do_not_pay_again | yes |
| 別の資産 | do_not_pay_again | yes |
| 複数の移動（同じ宛先・違う宛先） | do_not_pay_again | yes |
| 照合が時間内に終わらない | do_not_pay_again | yes |
| 失敗した取引 | do_not_pay_again_yet | no |
| 見つからない・まだ確定していない | do_not_pay_again_yet | unknown |
| payer の送金が無い・読む資産の送金が無い・読まない網 | do_not_pay_again_yet | unknown |
| チェーンが読めない（503） | do_not_pay_again_yet | unknown |

文の全部は `tests/after-pay-summary-1228.test.ts` の表にある。504 は本文を付けられないので、openapi に「支払いについて何も言わない」と書いた。

**なぜ**
初めて読む AI が、答えの最初の数行だけで「払い直さない」を選べるようにするため。

**影響**
- 欄が増えるだけ。`npm run listings:generate` 済み。
- after-pay は DB の読みが1本（最後に届いた購入）、EVM と Tempo ではブロックの読みが1本増える。どちらも失敗しても答えは返る。
- 払う前の答えへの組み込みはこの変更に入っていない（型だけ用意した）。
- MCP の `check_after_payment` は、チェーンを読めなかった時の本文が、共通の失敗文から `summary` つきの JSON に変わる（`isError` と HTTP 503 は同じ）。
- 要約の材料は `src/lib/after-pay/facts.ts` で「読めた・読めなかった・対象外・決められない」に分けた値だけ。場面を足す時はここに事実を足し、`tests/after-pay-scenes-1228.test.ts` の表に文を足す。
- url を渡さない時の掲載は vet402 が引いた物なので、「合った」と言わず、`payee.listing.url` の確認を先に求める。
- `record.tests` は、試行・届いた・決済されたが使える答えが無い、の 3 つを書く。

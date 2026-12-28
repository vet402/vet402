## 2026-12-28 vet402 が支払いを送った時、中身は返ったか（/track-record）

- **何を**: /track-record・/track-record.md・GET /api/v1/track-record。vet402 が署名した支払いを送った試みを、同じ URL・method・支払いチェーンで時刻順に並べ、直前の支払いの結果（中身が返った・返らなかった・無し）ごとに次の結果を数える。直近 60 日。直前の支払いは窓の外まで遡る。URL ごと・売り手のホストごとに 1 票の率と、settled で判定できた「届いた⇔届かなかった」の組の一覧（HTTP・返金・記録へのリンクつき）も出す。
- **なぜ**: 決済した購入だけを分母にすると、前回が無い所も 99% を超え、前回の結果の値打ちが見えない。買う側の問いは「ここへ払ったら中身が返るか」で、支払いを受けない・決済の失敗も外れになる。
- **「送った」の根拠**（l1-runner.ts の書き込みと、2026-12-28 の本番の読み取り。伏せた購入を除く全期間）:

| status | 扱い | 書く所と根拠 |
| --- | --- | --- |
| settled | 送った | 照合が chain で確かめた行 |
| settle_failed | 送った | classify-response.ts（応答なし、または受領証の無い 200 以外）。落ちた時は auth_nonce（有料の要求の直前に書く）がある行だけ settle_failed、無い行は request_error |
| delivered_no_receipt | 送った | classify-response.ts（200・受領証なし）。97 件すべて 2xx・本文あり |
| settle_claimed_unverifiable | 送った | classify-response.ts（申告の識別子が形式不正）。本番 0 件 |
| settle_claim_refuted | 送った | 照合が申告を否定した行。4 件すべて 2xx・本文あり |
| gateway_not_charged_expired | 送った | arc-gateway-verify.ts（署名を送ったが期限まで請求されなかった）。3 件すべて 402 |
| settle_claimed・in_flight | 待ち（件数だけ） | 照合の前・実行中 |
| no_eligible_accept・over_cap・price_mismatch・payto_mismatch・payto_operator_self・no_402・no_fee_payer・timeout_too_long・budget_denied・halted・request_error | 送る前に止めた（件数だけ） | purchase-stage.ts HTTP_402_STAGE_STATUSES ほか。本番の全行で spent_units = 0 |

- **定義で選んだ所**: (1) settled でないが 2xx と本文が返った行は「中身が返った」に入れ、件数を別に出す（contentCameBackPaymentNotConfirmed）。「届かなかった」に入れると問いへの答えが事実と逆になる。state の l1.delivered は settled が条件なので、そちらより多くなる。(2) 自社の資金切れの行（notPayerUnfundedPredicate）は、直前の支払いにも使わない。(3) settled の内訳は delivery.ts と同じ関数。
- **残る不確かさ**: eip155:4663 の公開記録から取り込んだ settle_failed が 2 件ある（evm-lane-ingest.ts。HTTP 402・送金なし・auth_nonce なし）。支払いを送った記録として扱ったが、署名の実物は台帳に無い。 auth_nonce の無い古い settle_failed が 1,458 件ある。全件に支払い付きの要求への HTTP 応答（400〜503）があるので「送った」に数えた。
- **影響**: 読み取りだけ。ALLOW の成績とは呼ばない（当時の判定を計算し直していない）。頁と .md は 5 分の Data Cache、1 時間を超えた写しは使わない。DB が読めない時は数字を出さない。

# 2026-12-29: reconcile-open（未記録の残り）

払い手照合で、一度 `unrecordedTxs` に載った取引は、購入台帳・払い手の外の台帳・本番環境変数 `PAYER_RECONCILE_REVIEWED_TXS` のいずれかで説明できるまで `total_unrecorded` に残る。説明済みの取引ハッシュと理由はリポ・ログ・cron 応答に出さず、件数と `explained` だけを返す。
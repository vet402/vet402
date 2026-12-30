## 2026-12-31 sellers.json の行に last_delivered_at を足す

- 値は last_delivered_at_30d と同じ（null も同じ）。期間は入れ物の window_days で読む形の利用者がいるため、期間の付かない名前を足した（https://github.com/withanchor/anchor/issues/62）。
- last_delivered_at_30d は消さない・変えない。行数・並び・ライセンスも変えない。
- null は「window_days の間に届いた記録が無い」で、「一度も届いていない」ではない。説明にそう書いた。

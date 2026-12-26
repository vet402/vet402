## 2026-12-27 SDK 0.15.0・MCP 0.5.0 の公開前の直し

- Solana の支払いも、答えを渡し終えたら次の購入ができる。
- 配達率の下限は、数えられる試行が無い時は満たしていないと扱う。payOrRefuse と payChecked は同じ関数を使う。
- 見積もりは Base USDC の exact だけを読む。v1 の "base" も読む。
- 承認の保留はサーバーの期限で切れる（最長25分）。
- find_and_pay は mode を省くと見積もりだけを返す。
- payChecked の錠は hostname を持つ。別の機械の錠は奪わない。書きかけの錠は待つ。
- findAndPay: 同じ仕事を同時に2つ始めると、2つ目は署名せずに same_job_in_progress で終わる。
- 売り手の URL の検査を1つの関数にそろえた。

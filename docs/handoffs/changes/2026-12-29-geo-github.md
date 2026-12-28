## 2026-12-29 README の頭を買う側の問いの言葉にし、docs/answers に7枚を足した

- **何を**: README の題と最初の文を「x402 の API が本物かを払う前に確かめる」の1つの仕事にした。測った数字は期間と分母つき。`docs/answers/` に、買う側の問い1つに1枚の頁を7枚。README から表でつないだ。
- **なぜ**: 買う側の問いに、1枚で答えと手順を返すため。
- **影響**: 文書と試験だけ。鍵なしの無料の回数は README の「Try in 30 seconds」の1行に在り、7枚はそこへリンクする（`tests/docs-answers-1229.test.ts` が守る）。台本は `gate.py`・`auth_state.py`・`delivery_log.py` の3つで、頁の中のコードがそのまま動く。

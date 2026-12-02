## 2026-12-02 q06: /docs/api の Quickstart に鍵付きの手順を足す

- **何を**: `/docs/api` の Quickstart に「2. Score a wallet with an API key」を足した。ダッシュボードの見本の payee を `src/lib/docs/signup-first-call.ts` の定数にそろえた。`tests/signup-funnel-q06.test.ts` で固定。
- **変えていない物**: `/signup` の成功画面。最初の呼び出しは resource decision のまま（監査 A-07: 支払いの判断は getDecision で行う）。途中の commit で wallet score に変えたが、戻した。

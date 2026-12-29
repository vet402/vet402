## 2026-12-29 一覧の検索で見つかる言葉を、有料の2つの入口の説明とタグに足す
- **何を**: `/api/v1/paid/check` の description・serviceName・tags に seller reputation / reliability / endpoint delivery record を、`/api/v1/paid/find` の description に which weather API delivers を入れた。同じ文を openapi.yaml・docs・llms.txt・listings・golden にそろえた。
- **なぜ**: CDP Bazaar の検索は言葉の一致だけでなく掲載全体の意味で選ぶ（説明にしか無い ALLOW WARN BLOCK では出ない。12/29 実測）。10語のうち7語で vet402 が出ていなかった。点数と詐欺の判定は答えに無いので、trust score と scam は書かない。
- **影響**: 値段・払い先・accepts・extensions は1字も変わらない。CDP の一覧は、それぞれの入口で決済が通った時に新しい文へ変わる。デプロイだけでは変わらない（paid/find の最後の決済は 12/22）。

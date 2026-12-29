## 2026-12-29 L0 の行に vet402-protect の控えを残し、Protect の条件を照らす関数を足す

- **何を**: 402 に `auth-capture` の行と `vet402-protect` の拡張がある時だけ、L0 の行の `raw_response_meta.protect` に、その offer（最大4件）・origin・宣言の hash を残す。`src/lib/protect-terms/match.ts` は、登録された条件が1つの出品に当てはまるかを返す純関数（どの口からも呼ばない）。`trust-view.ts` は、origin の判定を読む所を `readOriginTrust` に分けた。
- **なぜ**: 条件を照らすには、店の402が実際に何を出したかの控えが要る。今の行には scheme も拡張も残らない。
- **影響**: 判定・理由・公開の答えは変わらない。控えを作れない時は書かないだけで、プローブは続く。`/api/v1/demo/verify` は L0 の結果をそのまま返すので、控えを外してから返す。

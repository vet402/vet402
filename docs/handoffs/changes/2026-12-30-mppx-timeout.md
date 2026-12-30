## 2026-12-30 SDK README: the mppx example stops waiting for vet402 after 5 seconds

- **What**: `checkVet402Resource` に既定の時間切れが無く、vet402 がつながったまま答えないと例の支払いが止まった。例に `signal: AbortSignal.timeout(5000)` を足し、答えない偽サーバーの試験を2件足した。
- **Verify**: `cd packages/sdk && node --test test/mppx.test.mjs`（29件、`fail 0`）。例の1行を消すと、答えない試験が終わらない。

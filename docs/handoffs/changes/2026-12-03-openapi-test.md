## 2026-12-03 openapi の一時的な比較を、残る性質の試験に替える

- **何を**: `tests/blind-pr3-public-surfaces.test.ts` の「openapi.yaml が origin/main と salts の path 以外同一」を、「salts の path が1回だけ載る・2026-12-15.1 を先に載せない」に替えた。
- **なぜ**: origin/main との比較は合流した瞬間に必ず落ちる（#359 の後、main の CI が失敗した）。
- **影響**: 試験だけ。公開物とコードは変わらない。

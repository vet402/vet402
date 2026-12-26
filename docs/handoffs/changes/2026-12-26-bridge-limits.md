## 2026-12-26 回数の上限が無かった口と、橋の 503

- `POST /api/v1/observatory/anchors/tx`: 秘密を比べる前に IP ごと1分10回。超えたら 429、枠の置き場が読めなければ 503。
- `POST /api/v1/safe-pay/protect-eligibility`: IP ごと1分30回。超えたら 429（E_RATE_LIMITED）、枠の置き場が読めなければ 503（E_UNAVAILABLE）。
- `GET /api/v1/protect-bridge/trust`: 枠の置き場が読めない時は 429 でなく 503。橋のほかの4つの口と同じ。

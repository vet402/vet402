## 2026-12-29 診断: 本文がヘッダの提示の一部だけでも食い違いにしない（issue 439）

- `/api/v1/diagnose` の `header_body` は、本文の提示が全部ヘッダにあれば通す。順番と、resource のクエリだけの違い、本文に resource が無いことは食い違いにしない。
- 本文にヘッダに無い提示（宛先・額・資産・チェーン・方式・resource のどれかが違う）が 1 つでもあれば、これまでどおり `fail` と BLOCK。
- 承認払いが使う `challengeAcceptsForPay` は変えていない。完全な一致だけを通す。
- 残り: issue 439 の 1 つ目（`maxTimeoutSeconds`・`extra.name`・`extra.version` の検査）は別の変更で入れる。

## 2026-12-25 承認リンクの試験が1秒の境目で落ちる件を直した

- tests/approve-pay.pg.test.ts は、残り120秒ちょうどの署名を作っていた。サーバーは残り120秒以上を求めるので、署名と確認の間に秒が1つ進むと authorization_expired になった。
- 画面と同じ窓（APPROVAL_AUTH_VALID_AFTER_LEAD_SEC・APPROVAL_AUTH_VALID_BEFORE_SEC）で署名する。120秒の境目は tests/approve-signature-window.test.ts が決まった時刻で確かめる。製品のコードは変えていない。

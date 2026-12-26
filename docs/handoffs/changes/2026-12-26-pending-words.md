## 2026-12-26 確認待ちの購入を「届いていない」と書かない

- 有料の答えが返ってからチェーンの確認が済むまで（ふつう最大およそ45分）、記録ページと check が「none delivered」「No paid test … has returned content」と書いていた。答えは返っているので事実と逆だった。
- `evidence_age` に `awaiting_confirmation`・`awaiting_confirmation_since_last_delivery`・`newest_awaiting_confirmation_at` を足し、文とカードはこれを読む。面ごとに数え直さない。
- 判定・reason_codes・届いた数・配達率は変えていない。確認が済むまで届いたとは数えない。
- 「newer」は、応答に出す最後の配達（兄弟行・窓の外を含む）より新しい時だけ書く。

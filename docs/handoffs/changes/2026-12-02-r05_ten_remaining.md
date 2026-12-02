## 2026-12-02 公開鍵一覧に有効期間を足す（A-L4 R7）

- **何を**: `/.well-known/vet402-keys.json` の各鍵に `valid_from` と `valid_until`（UTC の暦日か null）を足した。今署名する鍵の開始日は `VET402_RESPONSE_SIGNING_VALID_FROM` から読み、無い・実在しない日は null、終了日は null のまま。前の鍵は `VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK` の同名の欄を写す。空の期間（終了が開始以前）は両方 null にして鍵は残す。署名の照合は kid のままで、期間の外でも拒否しない。
- **なぜ**: ten-C の未済のうち、承認が要る鍵の移し替えや L1 の書き手を触らずに済む一番小さい項目（BACKLOG の A-L4 R7 の残り）。読んだ人が、ある UTC 日にどの公開鍵が掲載されていたかを見られるようにする。
- **影響**: 鍵が無いときの `{"keys":[]}` は不変。本番の開始日は `VET402_RESPONSE_SIGNING_VALID_FROM` を入れるまで null（日付は推測して書き込まない）。変数名だけ `.env.example` に足した（値は空）。秘密鍵の置き場所は変えていない。

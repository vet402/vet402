## 2026-11-30 申し送りを変更ごとのファイルに分ける

- **何を**: 申し送りの置き場を `docs/handoffs/changes/YYYY-MM-DD-<ブランチ名>.md`（1変更1ファイル）に変えた。`docs/handoffs/CHANGELOG.md` は冒頭の使い方だけ書き換え、過去の節は残す。`.gitattributes` で CHANGELOG.md を `merge=union` にした（古い手順で先頭に足す PR が来ても、両方の節を残す）。試験 tests/handoff-changes-layout-1130.test.ts。
- **なぜ**: 11/30 に CHANGELOG.md の先頭の衝突で PR を5回作り直した（#307→#315、#309→#317→#318、#308→#319 など）。
- **影響**: 申し送りを書くセッション（vet402.com・グラント戦略・ハッカソン戦略）は、今後このフォルダにファイルを足す。

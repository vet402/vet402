## 2026-12-29 そのまま動く買い手のプログラムを /docs/sdk-program.md に置いた

**何を**: 確かめる・上限の中で払う・答えを保存する、を 1 つのファイルで行う TypeScript を `/docs/sdk-program.md` に載せた（文字だけの頁。人のブラウザは `/docs/safe-pay` へ）。`/docs/sdk.md` と `/docs/safe-pay` から 1 行で案内する。`createFilePaymentJournal` と `createFileSpendLedger` の例は絶対の場所にした。結果の欄の型、財布を替えた時、404 の時の 1 行ずつも同じ頁に置いた。
**なぜ**: 説明だけで書くと、答えの保存と同時の起動を自作する事になり、相対の場所では別のフォルダから動かした時に前の支払いが見つからない。
**影響**: `tests/sdk-program-1229.test.ts` が、頁の文字列を取り出して公開中の @vet402/sdk 0.15.0 で動かす。プログラムか SDK の版を変えたら回す。`packages/sdk/README.md` の例も直した。npm の頁に出るのは次の公開の時。

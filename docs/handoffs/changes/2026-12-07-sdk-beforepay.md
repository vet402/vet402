## 2026-12-07 @vet402/sdk 0.10.11 に beforePay の口（vet402BeforePay）を足した

- **何を**: `vet402BeforePay()` を追加した。署名の前に `beforePay` を呼ぶ払い手（例: `@priors/x402` の `createPayer`）に渡すと、呼び手が頼んだ URL（`resource`）を vet402 で引き、BLOCK なら `Vet402BeforePayRefused` を投げて支払いを止める。売り手の言葉（`payTo`・`requirement`・`extensions`）は読まない。method は設定から取る（既定 GET）。`signal` で2つの読み（resolve・decision）を止める。投げる文は200字以内で、売り手の文を入れない。vet402 に載っていない URL・ローカル・vet402 自身の API は素通し、WARN は `refuseWarn: true` のときだけ止める。vet402 が読めないときは `onLookupError`（既定 "allow"）。あわせて `checkVet402Resource` が `signal` を受け取るようにした。commit 3302fd2。
- **なぜ**: priors（priors-agents/priors）は README の beforePay 節で「呼び手が持つ物か、自分で読む登録簿と照らせ」「信頼できるのは resource」と書いていて、他社の払い先検査を既に載せている（#27）。vet402 はその登録簿になれる。Hermes 経由の vet402 呼び出しを増やす案2（オーナー 12/07 18:08「全て採用」）。
- **影響**: SDK の試験は 2,249 件すべて通過（新しい試験 6 件）。0.10.11 は 12/07 20:05 JST に npm へ公開済み（dist-tags.latest = 0.10.11・新しいフォルダで install して vet402BeforePay を import できることを確認）。/docs/safe-pay にも1文足した。priors への issue の送信は、オーナーの全文承認の後。

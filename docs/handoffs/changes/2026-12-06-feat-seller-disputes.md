## 2026-12-06 売り手からの申し立てと判定の公開（/x402/seller-disputes・売り手頁の節）

**何を**: 版管理の正典 `src/lib/observatory/seller-disputes.ts` に申し立てを 1 件ずつ置き（1 件目は fmf-x402.workers.dev の price_mismatch・2026-12-06）、`/x402/seller-disputes`（と `/x402/seller-disputes.json`）で全件を表にした。各件について、今の active 掲載（host が hostSuffix そのものかその下位）の最新 L0 を読み、理由コードで落ちている数・通っている数・判定が効いた後（effectiveFrom 以後）に測り直した数を出す（`seller-disputes-public.ts`）。売り手頁は host が接尾辞に当たるときだけ節（`DisputesSection.tsx`）を出す。Dataset JSON-LD・sitemap・llms.txt・/x402/statistics からのリンク。

**なぜ**: 売り手の申し立てに vet402 がどう判定し、判定の後に測定で何が変わったかを、日付と数で検証できる形にするため。

**影響**: 売り手のメールの文面・異議の中身・メールアドレス・人名は正典に持たない（tests/seller-disputes.test.ts が項目名とアドレスを検査）。「測り直し」は受付の日付ではなく effectiveFrom（判定のコードが本番に載った時刻）で数える。同じ日の判定前の測定を「測り直し」に入れないため。新しい件は正典に 1 行足す。受付時点の数（atReceipt）はその日に読んだ値で固定。

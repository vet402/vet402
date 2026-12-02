## 2026-12-02 月次凍結の試験を実時計に合わせた

- `tests/monthly-freeze-before-after.pg.test.ts` の「12/1: 凍結月の行が 1 行だけ足される」は、UTC の 12/2 から必ず落ちていた。`frozen_at` は DB の実時計で決まり、凍結の行は凍結した UTC 日以降の root にだけ入る（`buildAnchorPayloadWithMonthlyLines`）。
- 試験は、行が入る日を `frozenAt` から決めるようにした。12/1 と凍結日が違うときは、12/1 の root に行が入らないことも確かめる。
- 実装は変えていない。

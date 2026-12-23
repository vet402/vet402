// ============================================================
// 計算を小さく刻み、刻みの間に必ずほかの要求へ番を渡す。
// 入口: takeTurn（次の番まで待つ）、WorkClock.run（刻みで進む計算を、番を渡しながら最後まで進める）。
//
// Node は 1 本の流れなので、番はサーバー全体で 1 つの列にする。点検が 2 件同時に走っても、番の間に進むのはどちらか片方だけ。
// 1 回の番は SLICE_MS で切り上げる。1 段がそれより長い時は MAX_STEP_MS で外から止める（time-limit.ts）。
// ============================================================
import { runWithTimeLimit, TimeLimitReached } from "./time-limit";

export const SLICE_MS = 20;
/** A slice that has not ended by itself is cut off here. Real files stay far below it. */
export const MAX_STEP_MS = 100;

let last: Promise<void> = Promise.resolve();

/** Resolves on a later pass of the event loop, one caller for each pass. */
export function takeTurn(): Promise<void> {
  last = last.then(() => new Promise<void>((done) => setImmediate(done)));
  return last;
}

/** Computing time with one limit for all the work it runs. Waiting for a turn does not count. */
export class WorkClock {
  constructor(public left: number) {}
  async run<T>(steps: Generator<void, T, void>, limitMs: number): Promise<T> {
    const least = this.left - limitMs;
    for (;;) {
      await takeTurn();
      const may = this.left - Math.max(0, least);
      if (may <= 0) throw new TimeLimitReached();
      const from = performance.now();
      try {
        const end = runWithTimeLimit(() => {
          for (;;) {
            const step = steps.next();
            if (step.done) return step;
            if (performance.now() - from >= SLICE_MS) return null;
          }
        }, Math.min(may, MAX_STEP_MS));
        if (end !== null) return end.value;
      } finally {
        this.left -= performance.now() - from;
      }
    }
  }
}

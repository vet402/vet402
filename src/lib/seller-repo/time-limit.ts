// ============================================================
// 同期の関数に時間の上限を付ける（正規表現が終わらない入力で要求ごと固まらないため）。
// 入口: runWithTimeLimit。
//
// node:vm の timeout は V8 の実行を外から止めるので、正規表現の途中でも止まる。vm に渡すのは下の固定の 1 行だけで、
// リポの文字列は fn が読むデータのまま。リポのコードをここで実行することはない。
// ============================================================
import vm from "node:vm";

const CALL = new vm.Script("call()");

export class TimeLimitReached extends Error {
  constructor() {
    super("time_limit_reached");
    this.name = "TimeLimitReached";
  }
}

export function runWithTimeLimit<T>(fn: () => T, timeoutMs: number): T {
  let result: { value: T } | undefined;
  const context = vm.createContext({
    call: () => {
      result = { value: fn() };
    },
  });
  try {
    CALL.runInContext(context, { timeout: Math.max(1, Math.floor(timeoutMs)) });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new TimeLimitReached();
    throw error;
  }
  return result!.value;
}

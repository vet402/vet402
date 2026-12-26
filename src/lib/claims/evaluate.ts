// ============================================================
// docs/claims.yaml の `check.assert` を評価する最小の式エンジン。
//
// 依存を増やさない。文法は 1 行だけ:
//   <dotted.path> <op> <literal>
//   op      : >= <= == != > <
//   literal : 数値 / "文字列" / true / false / null / <n>% of <dotted.path>（>= <= > < の右だけ。割合の主張を件数で書かないため）
// これ以上を式に書きたくなったら、それは主張が複雑すぎる合図。
// ============================================================

export type EvalResult = { ok: boolean; actual: unknown; expected: string };

const EXPR = /^\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s*(>=|<=|==|!=|>|<|~)\s*(.+?)\s*$/;

const SHARE = /^(\d+(?:\.\d+)?)% of ([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)$/;

function parseLiteral(raw: string): unknown {
  if (/^"(?:[^"\\]|\\.)*"$/.test(raw)) return JSON.parse(raw);
  if (/^'[^']*'$/.test(raw)) return raw.slice(1, -1);
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  throw new Error(`unsupported assertion literal: ${raw}`);
}

function readPath(data: unknown, path: string): unknown {
  let cur: unknown = data;
  for (const seg of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function compare(op: string, a: number, b: number): boolean {
  return op === ">=" ? a >= b : op === "<=" ? a <= b : op === ">" ? a > b : a < b;
}

/** 式を評価する。パスが無ければ false（actual は undefined）。式が読めなければ throw。 */
export function evaluateAssertion(expr: string, data: unknown): EvalResult {
  const m = EXPR.exec(expr);
  if (!m) throw new Error(`unsupported assertion expression: ${expr}`);
  const [, path, op, rawLiteral] = m;
  const actual = readPath(data, path);
  const expected = expr.trim();
  const share = SHARE.exec(rawLiteral);
  if (share) {
    if (op !== "<" && op !== "<=" && op !== ">" && op !== ">=") throw new Error(`unsupported assertion expression: ${expr}`);
    const whole = readPath(data, share[2]);
    // 分母が無い・0 以下・数でないとき、分子が負か数でないときは、割合が言えないので偽。
    if (typeof actual !== "number" || !(actual >= 0) || typeof whole !== "number" || !(whole > 0)) return { ok: false, actual, expected };
    return { ok: compare(op, actual * 100, Number(share[1]) * whole), actual: `${actual} of ${whole}`, expected };
  }
  const want = parseLiteral(rawLiteral);

  if (op === "==") return { ok: actual === want, actual, expected };
  if (op === "!=") return { ok: actual !== want, actual, expected };
  // `~` は文字列の正規表現。cite が retrieved の直後に数字を持ち、`{` を含まないことをカナリアが見る。
  if (op === "~") {
    if (typeof want !== "string") return { ok: false, actual, expected };
    let re: RegExp;
    try {
      re = new RegExp(want);
    } catch {
      throw new Error(`unsupported assertion regex: ${want}`);
    }
    if (typeof actual !== "string") return { ok: false, actual, expected };
    return { ok: re.test(actual), actual, expected };
  }

  if (typeof actual !== "number" || typeof want !== "number") {
    return { ok: false, actual, expected };
  }
  return { ok: compare(op, actual, want), actual, expected };
}

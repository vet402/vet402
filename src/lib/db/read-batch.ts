// ============================================================
// 同じ範囲の中で同時に出た読み取りを、1 回の HTTP にまとめる（Neon の HTTP ドライバだけ・2027-01-02）。
//
// Neon の HTTP ドライバは 1 文が 1 回の HTTP。withReadBatching の中で await された SELECT か WITH の文を setImmediate まで貯め、
// client.transaction(…, { readOnly: true }) で送る（1 回に 12 文まで）。範囲の外と、書き込み・鎖・設定・待ちの語を含む文は今までどおり 1 文ずつ。
// まとめた 1 回が失敗するか遅いときは 1 文ずつ出し直すので、1 文の誤りや遅さは隣の文に及ばない。
// ============================================================
import { AsyncLocalStorage } from "node:async_hooks";
import type { NeonQueryFunction, NeonQueryPromise } from "@neondatabase/serverless";

type Client = NeonQueryFunction<false, false>;
type Query = NeonQueryPromise<boolean, boolean, unknown>;
type Waiting = { client: Client; query: Query; resolve: (value: unknown) => void; reject: (error: unknown) => void };

const BATCH_MAX = 12;
export const BATCH_SLOW_MS = 1_500;

const scope = new AsyncLocalStorage<{ waiting: Waiting[] }>();

/** fn の中（とそこから始まる非同期の処理）で同時に出た読み取りをまとめる。入れ子は外側の範囲のまま。 */
export function withReadBatching<T>(fn: () => Promise<T>): Promise<T> {
  return scope.getStore() ? fn() : scope.run({ waiting: [] }, fn);
}

const LEADING_COMMENTS = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;
const NOT_A_PLAIN_READ =
  /\b(?:into|update|delete\s+from|for\s+(?:no\s+key\s+update|key\s+share|share)|nextval|setval|set_config|lo_\w+|pg_(?:try_)?advisory\w*|pg_sleep\w*|pg_notify|pg_write_file|dblink\w*)\b/i;

/** まとめてよい文か。迷う文は false（今までどおり 1 文で出すだけ）。 */
export function isPlainRead(text: string): boolean {
  return /^(?:select|with)\b/i.test(text.replace(LEADING_COMMENTS, "")) && !NOT_A_PLAIN_READ.test(text);
}

const alone = (query: Query): Promise<unknown> => query.execute(query.queryData, query.opts);

// 1 文ずつ出し直した後は、先に来た答えが勝つ（読み取りなのでどちらも正しい）。
function send(group: Waiting[]): void {
  let split = false;
  const oneByOne = () => {
    if (split) return;
    split = true;
    for (const w of group) alone(w.query).then(w.resolve, w.reject);
  };
  if (group.length === 1) return oneByOne();
  const slow = setTimeout(oneByOne, BATCH_SLOW_MS);
  group[0]!.client
    .transaction(group.map((w) => w.query) as Parameters<Client["transaction"]>[0], { readOnly: true })
    .then((results: unknown[]) => group.forEach((w, i) => w.resolve(results[i])), oneByOne)
    .finally(() => clearTimeout(slow));
}

function run(client: Client, query: Query, text: string): Promise<unknown> {
  const here = scope.getStore();
  if (!here || (here.waiting[0] && here.waiting[0].client !== client) || (query.opts && "authToken" in query.opts && query.opts.authToken !== undefined) || !isPlainRead(text)) return alone(query);
  return new Promise((resolve, reject) => {
    here.waiting.push({ client, query, resolve, reject });
    if (here.waiting.length > 1) return;
    setImmediate(() => {
      const all = here.waiting.splice(0);
      for (let i = 0; i < all.length; i += BATCH_MAX) send(all.slice(i, i + BATCH_MAX));
    });
  });
}

/**
 * drizzle に渡す client。drizzle は client.query(text, params, opts) を await した時に HTTP を出す。db.batch() は同じ
 * NeonQueryPromise を await せずに client.transaction() へ渡すので、実体はそのまま返し、await の入口だけを替える。
 */
export function batchingNeonClient(client: Client): Client {
  const query = (text: string, params?: unknown[], opts?: Parameters<Client["query"]>[2]) => {
    const made = client.query(text, params, opts) as unknown as Query;
    let sent: Promise<unknown> | undefined;
    const go = () => (sent ??= run(client, made, text));
    made.then = ((ok, no) => go().then(ok, no)) as Query["then"];
    made.catch = ((no) => go().catch(no)) as Query["catch"];
    made.finally = ((done) => go().finally(done)) as Query["finally"];
    return made;
  };
  return new Proxy(client, { get: (target, key) => (key === "query" ? query : Reflect.get(target, key)) });
}

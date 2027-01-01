// 変異の実体（node:test の入れ子を避ける）。
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgres://takeshi@localhost:5432/cur_list90";

const MUTATIONS = [
  {
    name: "parser maps window_days 90 to 30",
    file: "src/lib/delivery/sellers-feed-query.ts",
    find: 'else if (value === "90") windowDays = 90;',
    replace: 'else if (value === "90") windowDays = 30;',
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "tests/delivery-sellers-90d.test.ts"],
    envDb: false,
  },
  {
    name: "DISTINCT ON removed in 90d purchases",
    file: "src/lib/decision/l1-window-purchases.ts",
    find: "SELECT DISTINCT ON (pu.endpoint_id, pu.network)",
    replace: "SELECT",
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-name-pattern", "90d feed:", "tests/delivery-sellers-90d.pg.test.ts"],
    envDb: true,
  },
  {
    name: "delivered predicate AND true in 90d EXISTS",
    file: "src/lib/delivery/sellers-feed-90d.ts",
    find: 'AND ${sql.raw(deliveredPredicate("pu"))}',
    replace: "AND true",
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-name-pattern", "90d feed:", "tests/delivery-sellers-90d.pg.test.ts"],
    envDb: true,
  },
  {
    name: "encodeFeedCursor always adds window_days",
    file: "src/lib/delivery/sellers-feed-query.ts",
    find: "if (c.window_days === 90) body.window_days = 90;",
    replace: "body.window_days = c.window_days ?? 30;",
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-name-pattern", "30d paginate next_cursor", "tests/delivery-sellers-90d.test.ts"],
    envDb: false,
  },
  {
    name: "window_days constant 90",
    file: "src/lib/delivery/sellers-feed-90d.ts",
    find: "export const DELIVERY_FEED_90_WINDOW_DAYS = 90;",
    replace: "export const DELIVERY_FEED_90_WINDOW_DAYS = 30;",
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-name-pattern", "90d feed:", "tests/delivery-sellers-90d.pg.test.ts"],
    envDb: true,
  },
  {
    name: "delivered field alignment",
    file: "src/lib/delivery/sellers-feed-90d.ts",
    find: "last_delivered_network: fromPurchase.last_delivered_network_30d,",
    replace: "last_delivered_network: 'eip155:1',",
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-name-pattern", "90d feed:", "tests/delivery-sellers-90d.pg.test.ts"],
    envDb: true,
  },
  {
    name: "publicPurchaseVisible in feed join",
    file: "src/lib/decision/l1-window-purchases.ts",
    find: "AND ${sql.raw(publicPurchaseVisible(\"pu\"))}",
    replace: "AND true",
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-name-pattern", "90d feed:", "tests/delivery-sellers-90d.pg.test.ts"],
    envDb: true,
  },
  {
    name: "last delivered from one purchase",
    file: "src/lib/delivery/sellers-feed-90d.ts",
    find: "const fromPurchase = lastDeliveredPurchaseOf(chainRows, counts.last_delivered_at);",
    replace: "const fromPurchase = lastDeliveredPurchaseOf(chainRows, null);",
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-name-pattern", "90d feed:", "tests/delivery-sellers-90d.pg.test.ts"],
    envDb: true,
  },
  {
    name: "cache key 90 separate",
    file: "src/lib/delivery/sellers-feed-cache.ts",
    find: "if (cached90 && now - cached90.at < DELIVERY_FEED_CACHE_MS) return cached90.data;",
    replace: "if (false && cached90 && now - cached90.at < DELIVERY_FEED_CACHE_MS) return cached90.data;",
    cmd: ["npx", "tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-name-pattern", "90d feed:", "tests/delivery-sellers-90d.pg.test.ts"],
    envDb: true,
  },
];

function patch(m) {
  const path = join(ROOT, m.file);
  const orig = readFileSync(path, "utf8");
  if (!orig.includes(m.find)) throw new Error(`missing patch anchor in ${m.file}`);
  writeFileSync(path, orig.replace(m.find, m.replace), "utf8");
  return () => writeFileSync(path, orig, "utf8");
}

const rows = [];
for (const m of MUTATIONS) {
  const restore = patch(m);
  try {
    const env = { ...process.env, DATABASE_URL: "" };
    delete env.NODE_TEST_CONTEXT;
    if (m.envDb) env.TEST_DATABASE_URL = TEST_DB;
    const r = spawnSync(m.cmd[0], m.cmd.slice(1), { cwd: ROOT, env, encoding: "utf8", timeout: 110_000 });
    const killed = r.status !== 0;
    rows.push({ mutation: m.name, test: m.cmd.at(-2), killed });
    if (!killed) {
      console.error(`MUTATE NOT KILLED: ${m.name}\n${r.stdout}\n${r.stderr}`);
      process.exit(1);
    }
  } finally {
    restore();
  }
}
console.log("mutation_table", JSON.stringify(rows));
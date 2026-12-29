// ============================================================
// 記事（src/lib/answers/）の日付つきの見本を、本番の今の答えで取り直す。払わない・署名しない。
//
//   VET402_API_KEY=... npx tsx scripts/answers-refresh.ts [<URL> <METHOD> <上限USD>] [--published YYYY-MM-DD] [--dry]
//
// 書き換える物: samples.ts の SELLER_SAMPLE と、posts.ts の PUBLISHED。文は変えない。
// after-pay の見本は、今も同じ答えかを確かめるだけで書き換えない。1 つでも合わなければ何も書かない。
// 鍵は vet402.com への要求にだけ付ける。
// ============================================================
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { BEFORE_PAY_SCRIPT } from "@/lib/answers/before-paying";
import { AFTER_PAY_SAMPLE, SELLER_SAMPLE } from "@/lib/answers/samples";

const SAMPLES = "src/lib/answers/samples.ts";
const POSTS = "src/lib/answers/posts.ts";
const API = "https://vet402.com/api/v1";
const DAY_MS = 86_400_000;
/** 上から順に試す。Base の USDC で払え、値段の小さい売り手。 */
const CANDIDATES = [
  ["https://api.exa.ai/search", "POST", "0.01"],
  ["https://weather.samedaydesk.com/forecast", "GET", "0.01"],
  ["https://products.openverbs.com/v1/amazon-search", "POST", "0.01"],
] as const;

type SellerValues = { checkedAt: string; url: string; method: string; capUsd: string; deliveredOn: string; payTo: string; priceUsd: string };

function setField(block: string, key: string, value: string): string {
  if (!/^[\w:/.?=&%~-]+$/.test(value)) throw new Error(`${key}: unexpected characters`);
  const line = new RegExp(`^( {2}${key}: )"[^"]*",$`, "m");
  if (!line.test(block)) throw new Error(`${key}: line not found`);
  return block.replace(line, (_, head: string) => `${head}"${value}",`);
}

export function rewriteSamples(src: string, seller: SellerValues): string {
  const at = src.indexOf("export const AFTER_PAY_SAMPLE");
  if (at < 0) throw new Error("AFTER_PAY_SAMPLE not found");
  const { checkedAt, url, method, capUsd, deliveredOn, payTo, priceUsd } = seller;
  const top = Object.entries({ checkedAt, url, method, capUsd, deliveredOn, payTo, priceUsd }).reduce((s, [k, v]) => setField(s, k, v), src.slice(0, at));
  return top + src.slice(at);
}

export function rewritePublished(src: string, day: string): string {
  const line = /^const PUBLISHED = "\d{4}-\d{2}-\d{2}";$/m;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !line.test(src)) throw new Error("PUBLISHED: bad date or line not found");
  return src.replace(line, `const PUBLISHED = "${day}";`);
}

const minute = () => `${new Date().toISOString().slice(0, 16)}Z`;
const headers = () => ({ "content-type": "application/json", ...(process.env.VET402_API_KEY ? { authorization: `Bearer ${process.env.VET402_API_KEY}` } : {}) });

async function readJson(url: string, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, headers: headers(), redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (res.status !== 200) throw new Error(`HTTP ${res.status} from ${new URL(url).pathname}`);
  return res.json();
}

/** 頁の台本を 1 文字も変えずに動かす。鍵がある時は、vet402.com 宛てにだけ足す（リダイレクト先には付かない）。 */
function runPageScript(url: string, method: string, cap: string): string {
  const run = `import os, sys, urllib.request
send = urllib.request.urlopen
def keyed(req, *a, **k):
    if req.full_url.startswith("https://vet402.com/") and os.environ.get("VET402_API_KEY"):
        req.add_unredirected_header("Authorization", "Bearer " + os.environ["VET402_API_KEY"])
    return send(req, *a, **k)
urllib.request.urlopen = keyed
exec(sys.stdin.read())`;
  const r = spawnSync("python3", ["-I", "-c", run, url, method, cap], { input: BEFORE_PAY_SCRIPT, encoding: "utf8", timeout: 90_000 });
  return (r.stdout + r.stderr).trim().split("\n").at(-1) ?? "";
}

async function trySeller(url: string, method: string, capUsd: string, asked: boolean): Promise<SellerValues | string> {
  const checkedAt = minute();
  const pass = /^PASS (0x[0-9a-fA-F]{40}) (\d+\.\d+) USDC$/.exec(runPageScript(url, method, capUsd));
  if (!pass) return "the page script did not print PASS";
  const answer = await readJson(`${API}/check?${new URLSearchParams({ url, method })}`);
  const delivered = answer.evidence_age?.last_delivered_at;
  if (answer.recommendation !== "ALLOW" || typeof delivered !== "string") return `check answered ${answer.recommendation}`;
  const hoursLeft = (Date.parse(delivered) + 30 * DAY_MS - Date.now()) / 3_600_000;
  if (hoursLeft < 24 && !asked) return `ALLOW, but its last delivery is 30 days old in ${hoursLeft.toFixed(1)} hours`;
  return { checkedAt, url, method, capUsd, deliveredOn: delivered.slice(0, 10), payTo: pass[1]!, priceUsd: pass[2]! };
}

async function main(argv: string[]): Promise<void> {
  const dry = argv.includes("--dry");
  const p = argv.indexOf("--published");
  const published = p < 0 ? minute().slice(0, 10) : (argv[p + 1] ?? "");
  const asked = argv.filter((a, i) => !a.startsWith("--") && (p < 0 || i !== p + 1));
  if (asked.length !== 0 && asked.length !== 3) throw new Error("pass <URL> <METHOD> <cap in USD>, or none of them");

  let seller: SellerValues | null = null;
  for (const [url, method, cap] of asked.length === 3 ? [asked as [string, string, string]] : CANDIDATES) {
    const got = await trySeller(url, method, cap, asked.length === 3);
    if (typeof got !== "string") {
      seller = got;
      break;
    }
    console.log(`skipped ${url}: ${got}`);
  }
  if (!seller) throw new Error("no seller passed. Nothing was written");

  const { network, transaction, do: want, moved, amountUsd } = AFTER_PAY_SAMPLE;
  const { summary } = await readJson(`${API}/after-pay`, { method: "POST", body: JSON.stringify({ network, transaction }) });
  if (summary?.do !== want || summary.money?.moved !== moved || summary.money.amount !== `${amountUsd} USDC` || summary.money.network !== network) {
    throw new Error(`after-pay answered ${JSON.stringify(summary?.do)} ${JSON.stringify(summary?.money)}. Nothing was written`);
  }

  const samples = rewriteSamples(readFileSync(SAMPLES, "utf8"), seller);
  const posts = rewritePublished(readFileSync(POSTS, "utf8"), published);
  for (const [k, v] of Object.entries(seller)) console.log(`${k}: ${SELLER_SAMPLE[k as keyof SellerValues]} -> ${v}`);
  console.log(`after-pay: still ${want}, ${moved}, ${amountUsd} USDC. Its sample is unchanged`);
  console.log(`PUBLISHED -> ${published}`);
  if (dry) return console.log("dry run, nothing written");
  writeFileSync(SAMPLES, samples);
  writeFileSync(POSTS, posts);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`answers-refresh: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}

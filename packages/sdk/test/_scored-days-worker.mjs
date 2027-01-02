// The runs of a scored forecast buyer, in a process of its own that can be killed. No network, no money.
// node _scored-days-worker.mjs <root>, with the scene in <root>/scene.json.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mock } from "node:test";
import { planExample, runExample } from "../../../examples/scored-forecast-buyer/run-day.mjs";
import { ERC20_TRANSFER_TOPIC } from "../dist/pay-or-refuse.js";
import { AUTHORIZATION_STATE_SELECTOR, AUTHORIZATION_USED_TOPIC } from "../dist/safe-pay-journal.js";
import { scoredHistory } from "../dist/scored-buyer/history-file.js";
import { fxReference } from "../dist/scored-buyer/kinds/fx-reference.js";
import { stationPlace } from "../dist/scored-buyer/places.js";
import { USDC, b64, bare, world } from "./_safe-pay-harness.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const root = process.argv[2];
const file = (name) => join(root, name);
const { config, days, prices, payTo, off, down, broken, crashes, temps } = JSON.parse(readFileSync(file("scene.json"), "utf8"));
const lines = (name) => (existsSync(file(name)) ? readFileSync(file(name), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const note = (name, row) => appendFileSync(file(name), `${JSON.stringify(row)}\n`);
const die = () => {
  process.kill(process.pid, "SIGKILL");
  for (;;);
};

let now = config.started_ms;
let day = 0;
let answered = false;
mock.timers.enable({ apis: ["Date"], now });
const diesAt = (at) => crashes.some((c) => c.day === day && c.at === at) && !lines("died.jsonl").some((d) => d.day === day && d.at === at) && (note("died.jsonl", { day, at }), true);

// The chain: two seconds a block, final after fifteen minutes. Only a signed authorization that reached a shop moves money.
const BASE_SEC = config.started_ms / 1000 - 86_400;
const hex = (n) => `0x${n.toString(16)}`;
const word = (n) => `0x${BigInt(n).toString(16).padStart(64, "0")}`;
const blockAt = (ms) => Math.floor((ms / 1000 - BASE_SEC) / 2);
const logsOf = (m) => {
  const at = { address: USDC, blockNumber: hex(blockAt(m.at_ms)), transactionHash: m.tx };
  return [
    { ...at, topics: [AUTHORIZATION_USED_TOPIC, word(m.from), m.nonce], data: "0x", logIndex: "0x1" },
    { ...at, topics: [ERC20_TRANSFER_TOPIC, word(m.from), word(m.to)], data: word(m.value), logIndex: "0x2" },
  ];
};
const rpc = async (method, params) => {
  const final = blockAt(now - 15 * 60_000);
  const moved = lines("moved.jsonl");
  if (method === "eth_chainId") return hex(8453);
  if (method === "eth_getBlockByNumber") {
    const n = params[0] === "finalized" ? final : Number(params[0]);
    return { number: hex(n), timestamp: hex(BASE_SEC + 2 * n) };
  }
  if (method === "eth_call") {
    const { to, data } = params[0];
    if (to.toLowerCase() !== USDC.toLowerCase() || !data.startsWith(AUTHORIZATION_STATE_SELECTOR)) throw new Error("other call");
    return word(moved.some((m) => m.nonce.slice(2) === data.slice(-64) && blockAt(m.at_ms) <= Number(params[1])) ? 1 : 0);
  }
  if (method === "eth_getTransactionReceipt") {
    const m = moved.find((x) => x.tx === params[0]);
    return m ? { status: "0x1", logs: logsOf(m) } : null;
  }
  if (method === "eth_getLogs") {
    const [{ fromBlock, toBlock, topics }] = params;
    return moved.map((m) => logsOf(m)[0]).filter((l) => l.topics[2] === topics[2] && Number(l.blockNumber) >= Number(fromBlock) && Number(l.blockNumber) <= Number(toBlock));
  }
  throw new Error(`no ${method}`);
};

const sellers = world(Object.fromEntries(config.shops.map((shop, i) => [shop, { verdict: "ALLOW", amount: String(prices[i]), payTo: payTo[i] }])));
const account = {
  address: sellers.signer.address,
  signTypedData: async (t) => {
    const signature = await sellers.signer.signTypedData(t);
    if (t.primaryType === "TransferWithAuthorization") {
      note("signed.jsonl", { day, nonce: t.message.nonce });
      if (diesAt("signed")) die();
    }
    return signature;
  },
};
const fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const i = config.shops.indexOf(bare(url));
  if (i < 0) return sellers.fetchImpl(input, init);
  if (down.shop === i && down.days.includes(day)) return new Response("down", { status: 500 });
  const payment = new Headers(init.headers).get("payment-signature");
  if (!payment) return sellers.fetchImpl(input, init);

  const a = JSON.parse(Buffer.from(payment, "base64").toString()).payload.authorization;
  if (lines("moved.jsonl").some((m) => m.nonce === a.nonce.toLowerCase())) return new Response("used", { status: 402 });
  const q = new URL(url).searchParams;
  const pair = q.get("base") && `${q.get("base")}-${q.get("quote")}`;
  const station = config.stations.find((s) => (pair ? s === pair : String(stationPlace(s).latitude) === q.get("lat") && String(stationPlace(s).longitude) === q.get("lon")));
  if (!station) return new Response("where", { status: 400 });
  const tx = `0x${createHash("sha256").update(a.nonce).digest("hex")}`;
  note("moved.jsonl", { day, at_ms: now, shop: i, station, from: a.from, to: a.to, value: a.value, nonce: a.nonce.toLowerCase(), tx, ...(pair && { date: q.get("date") }) });
  if (diesAt("moved")) die();

  const p = pair ? null : stationPlace(station);
  const date = (n) => new Date(now + n * DAY).toISOString().slice(0, 10);
  const body = broken.shop === i && broken.station === station && broken.day === day ? '{"data":' : pair ? JSON.stringify({ base: "EUR", quote: q.get("quote"), date: q.get("date"), rate: (temps[`${pair} ${q.get("date")}`] + off[i]) / 10_000 }) : JSON.stringify({
    data: {
      place: { latitude: p.latitude, longitude: p.longitude, timezone: p.timeZone },
      units: { temperature: "°C" },
      daily: [0, 1, 2].map((n) => ({ date: date(n), temperature_max: (temps[`${station} ${date(n)}`] + off[i]) / 10 })),
    },
  });
  let sent = false;
  const stream = new ReadableStream({
    pull(c) {
      if (!sent) c.enqueue(new TextEncoder().encode(body));
      else if (diesAt("answer")) die();
      else {
        answered = true;
        c.close();
      }
      sent = true;
    },
  }, { highWaterMark: 0 });
  return new Response(stream, { status: 200, headers: { "content-type": "application/json", "payment-response": b64({ success: true, transaction: tx, network: "eip155:8453", payer: a.from }) } });
};
/** The bank's file holds every bank day whose window has ended. */
const fetchPublic = async (url, init) => {
  if (url !== "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml" || init.redirect !== "error" || init.headers) throw new Error("other request");
  note("public.jsonl", { at_ms: now });
  const rows = Object.entries(temps).map(([key, units]) => [key.slice(-10), units]).filter(([date]) => fxReference.window("EUR-USD", date)?.end_ms <= now).sort().reverse();
  return new Response(`<?xml version="1.0"?><gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01"><gesmes:subject>Reference rates</gesmes:subject><gesmes:Sender><gesmes:name>European Central Bank</gesmes:name></gesmes:Sender><Cube>${rows.map(([date, units]) => `<Cube time="${date}"><Cube currency="USD" rate="${units / 10_000}"/></Cube>`).join("")}</Cube></gesmes:Envelope>`);
};
/** Nothing holds the hash when it is asked for the first time. The next run finds it. */
const anchor = async (sha256) => {
  const first = lines("anchors.jsonl").find((x) => x.sha256 === sha256);
  if (!first) note("anchors.jsonl", { sha256, at_ms: now + HOUR });
  return first && first.at_ms <= now ? { sha256, anchored_at_ms: first.at_ms } : null;
};
const nowMs = () => {
  // The outcome of a purchase is stored before the clock is read again.
  if (answered && diesAt("stored")) die();
  return now;
};

for (let run = lines("runs.jsonl").length; run < days * 2; run += 1) {
  day = Math.floor(run / 2);
  now = config.started_ms + day * DAY + (run % 2 ? 23 : 12) * HOUR;
  answered = false;
  mock.timers.setTime(now);
  note("runs.jsonl", { run });
  const planned = planExample({ config, nowMs: () => now });
  const r = await runExample({ config, account, fetch, rpc, anchor, nowMs, ...(config.role === "fx" && { fetchPublic }) });
  note("results.jsonl", { day, run, planned: planned.ok && planned.actions.filter((a) => a.do === "buy").length, ok: r.ok, problems: r.problems, stopped: r.stopped, did: r.did, usable: r.summary?.usable_days });
}
writeFileSync(file("end.json"), JSON.stringify(scoredHistory({ folder: config.history_dir }).read()));

// Stands in for @vet402/protect in tests: the same framing and the same end (stdin closes, running calls finish, then it
// leaves). It signs nothing and opens no connection. The config file says how it misbehaves, because the environment of
// the child is an allowlist. Everything that happens to it goes to a log file.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const at = process.argv.indexOf("--config");
const { fake, payerKeyFile } = JSON.parse(readFileSync(process.argv[at + 1], "utf8"));
const log = (event, more = {}) => appendFileSync(fake.log, `${JSON.stringify({ event, pid: process.pid, ...more })}\n`);
log("start", { ppid: process.ppid, env: process.env, argv: process.argv.slice(2) });
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => log("signal", { s }));
process.on("exit", (code) => log("exit", { code }));
process.stdout.on("error", () => log("stdout_error"));
// Whatever a test does, this process does not stay.
setTimeout(() => process.exit(9), 20_000).unref();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const HASH = `0x${"ab".repeat(32)}`;
const ANSWERS = {
  protect_order: { state: "none", paymentInfoHash: null },
  protect_quote: { available: true, reason: "ok", amount_usd: 0.5, network: "eip155:8453", refund: "full_if_not_delivered", refund_decided_within_sec: 900, required_keys: null },
  protect_pay: { paid: true, signedNow: true, paymentInfoHash: HASH, body: "売り手の文 ✓", spendRowId: null },
  protect_status: { state: "held" },
};
const out = (v) => process.stdout.write(typeof v === "string" ? v : `${JSON.stringify(v)}\n`);
const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const text = (id, t) => ok(id, { content: [{ type: "text", text: t }] });

async function toolsCall(id, { name, arguments: args }) {
  log("call", { name, args });
  const good = text(id, JSON.stringify(ANSWERS[name]));
  switch (fake.mode) {
    case "silent": return;
    case "die": return process.exit(3);
    // The last words arrive after the end of the process is known.
    case "answer_then_die": spawn("/bin/sh", ["-c", "sleep 0.3; printf '%s\\n' \"$1\"", "sh", JSON.stringify(good)], { stdio: ["ignore", "inherit", "ignore"] }).unref(); return process.exit(0);
    case "deaf": process.stdin.pause(); log("deaf"); await wait(500); return process.exit(4);
    case "late": await wait(fake.ms); log("finished", { name }); return out(good);
    case "broken_line": return out(`{"jsonrpc":"2.0","id":${id},"result":{"content":[\n`);
    case "broken_text": return out(text(id, "{\"paid\": tr"));
    case "text_not_object": return out(text(id, "\"paid\""));
    case "is_error": return out(ok(id, { isError: true, content: [{ type: "text", text: "{\"paid\":false,\"signedNow\":false}" }] }));
    case "two_results": {
      const line = (body) => JSON.stringify(text(id, JSON.stringify(body)));
      out(`${line({ paid: false, signedNow: false })}\n${line({ paid: true, signedNow: true, paymentInfoHash: HASH })}\n`);
      return;
    }
    case "two_results_late": {
      out(text(id, JSON.stringify({ paid: false, signedNow: false })));
      await wait(50);
      out(text(id, JSON.stringify({ paid: true, signedNow: true, paymentInfoHash: HASH })));
      return;
    }
    case "closes_stdout": closeSync(1); return;
    case "no_result": return out({ jsonrpc: "2.0", id });
    case "two_blocks": return out(ok(id, { content: [...good.result.content, ...good.result.content] }));
    case "rpc_error": return out({ jsonrpc: "2.0", id, error: { code: -32603, message: "SELLER TEXT" } });
    case "other_ids": for (const x of [String(id), id + 1000, null]) out(text(x, "{\"paid\":false,\"signedNow\":false}")); return;
    case "too_long": if (id !== 3) return out(good); // One character over the limit, so the end of the line is a chunk of its own.
      out("x".repeat(8_000_001)); await wait(300); return out(good);
    case "noise": {
      out("listening on nothing\n\n[1,2]\nnull\n");
      out({ jsonrpc: "2.0", method: "notifications/message", params: { id } });
      // A request of the child with the same id is not an answer.
      out({ jsonrpc: "2.0", id, method: "ping", result: { content: [{ type: "text", text: "{\"paid\":false,\"signedNow\":false}" }] } });
      // One byte at a time through the middle of a character, with the next line in the same chunk.
      const bytes = Buffer.from(`${JSON.stringify(good)}\nlast words\n`);
      for (let i = 0; i < bytes.length; i += 7) { process.stdout.write(bytes.subarray(i, i + 7)); if (i % 70 === 0) await wait(1); }
      return;
    }
    default: return out(good);
  }
}

let running = 0;
let closed = false;
const leave = () => { if (closed && running === 0) process.exit(0); };
// For the check that an app does not cut the child: one line per `tick` milliseconds.
if (fake.tick) setInterval(() => log("tick", { at: Date.now() }), fake.tick).unref();
const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("close", () => { closed = true; log("stdin_closed"); leave(); });
rl.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  running++;
  void (async () => {
    if (method === "initialize" && fake.mode === "swap") writeFileSync(payerKeyFile, "another wallet");
    if (method === "initialize" && fake.mode !== "mute") out(ok(id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "vet402-protect-buyer", version: fake.says ?? "9.9.9" } }));
    if (method === "tools/list") out(ok(id, { tools: Object.keys(ANSWERS).filter((n) => n !== fake.without).map((name) => ({ name, inputSchema: { type: "object", properties: name === "protect_pay" && !fake.byTheClock ? { call_finished_ids: {} } : {} } })) }));
    if (method === "tools/call") await toolsCall(id, params);
  })().finally(() => { running--; leave(); });
});

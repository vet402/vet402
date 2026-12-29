#!/usr/bin/env node
// Stand-ins for the programs that setup starts. The file name decides which one it is: claude, codex or npx.
// Each writes what it was given, arguments and environment, to $HOME/../calls.jsonl.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";

const me = basename(process.argv[1]);
const args = process.argv.slice(2);
const home = process.env["HOME"];
const base = dirname(home);
appendFileSync(join(base, "calls.jsonl"), `${JSON.stringify({ me, args, env: process.env, cwd: process.cwd() })}\n`);
const mode = existsSync(join(base, "mode")) ? readFileSync(join(base, "mode"), "utf8") : "";
const load = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});
const save = (path, v) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.${process.pid}`, `${JSON.stringify(v, null, 2)}\n`);
  renameSync(`${path}.${process.pid}`, path);
};
const fail = (text) => {
  console.error(text);
  process.exit(1);
};
/** The options before `--`. A value after --env is taken for as long as it does not look like an option, as commander does. */
function parse(list, greedy) {
  const cut = list.indexOf("--");
  const [head, command] = [list.slice(0, cut), list.slice(cut + 1)];
  const o = { env: {}, rest: [], command: command[0], args: command.slice(1) };
  for (let i = 0; i < head.length; i++) {
    if (head[i] === "--env") {
      do {
        const pair = head[++i];
        if (!pair.includes("=")) fail(`Invalid environment variable format: ${pair}`);
        o.env[pair.slice(0, pair.indexOf("="))] = pair.slice(pair.indexOf("=") + 1);
      } while (greedy && head[i + 1] !== undefined && !head[i + 1].startsWith("-"));
    } else if (head[i].startsWith("--")) o[head[i].slice(2)] = head[++i];
    else o.rest.push(head[i]);
  }
  return o;
}

if (mode === `${me}-fails`) fail("broken");
if (me === "claude") {
  const path = join(process.env["CLAUDE_CONFIG_DIR"] || home, ".claude.json");
  const v = load(path);
  if (args[1] === "add") {
    const o = parse(args.slice(2), true);
    if (o.scope !== "user" || o.transport !== "stdio" || o.rest.length !== 1) fail("usage");
    if (v.mcpServers?.[o.rest[0]]) fail(`MCP server ${o.rest[0]} already exists in user config`);
    save(path, { ...v, mcpServers: { ...v.mcpServers, [o.rest[0]]: { type: "stdio", command: o.command, args: o.args, env: o.env } } });
  } else if (args[1] === "remove" && args.join(" ") === "mcp remove --scope user vet402-wallet") {
    if (!v.mcpServers?.["vet402-wallet"]) fail("No user-scoped MCP server found");
    delete v.mcpServers["vet402-wallet"];
    save(path, v);
  } else fail("usage");
} else if (me === "codex") {
  // Kept as JSON beside a config.toml that has the table header.
  const dir = process.env["CODEX_HOME"] || join(home, ".codex");
  const v = load(join(dir, "fake.json"));
  const store = () => {
    save(join(dir, "fake.json"), v);
    const old = existsSync(join(dir, "config.toml")) ? readFileSync(join(dir, "config.toml"), "utf8").replace(/\[mcp_servers\.vet402-wallet\]\n/, "") : "";
    writeFileSync(join(dir, "config.toml"), old + Object.keys(v).map((n) => `[mcp_servers.${n}]\n`).join(""));
  };
  if (args[1] === "add") {
    const o = parse(args.slice(2), false);
    v[o.rest[0]] = { type: "stdio", command: o.command, args: o.args, env: o.env, env_vars: [], cwd: null };
    store();
  } else if (args[1] === "get" && args[3] === "--json") {
    if (!v[args[2]]) fail(`Error: No MCP server named '${args[2]}' found.`);
    const { startup_timeout_sec = null, ...transport } = v[args[2]];
    console.log(JSON.stringify({ name: args[2], enabled: true, disabled_reason: null, transport, enabled_tools: null, disabled_tools: null, startup_timeout_sec, tool_timeout_sec: null }, null, 2));
  } else if (args[1] === "remove") {
    delete v[args[2]];
    store();
  } else fail("usage");
} else {
  // npx: the MCP server.
  if (mode === "npx-404") fail("npm error code E404");
  if (mode === "npx-exits") process.exit(1);
  if (mode === "npx-silent") setInterval(() => undefined, 1000);
  else {
    console.log("a line that is not JSON");
    const info = JSON.parse(readFileSync(join(dirname(process.env.VET402_WALLET_FILE), "wallet.json"), "utf8"));
    createInterface({ input: process.stdin }).on("line", (line) => {
      const m = JSON.parse(line);
      const reply = (result) => console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
      if (m.method === "initialize") reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } });
      if (m.method !== "tools/call") return;
      if (m.params.name !== "wallet_status" || mode === "npx-error") return reply({ isError: true, content: [{ type: "text", text: "no" }] });
      const ready = mode !== "npx-not-ready" && existsSync(process.env.VET402_SPEND_RULES);
      const reason = mode.startsWith("npx-reason ") ? mode.slice(11) : null;
      if (reason) return reply({ content: [], structuredContent: { payer_ready: false, reason, how_to_fix: "The owner sets the spending limits.", address: info.address, problems: [] } });
      const why = ready ? { reason: null, how_to_fix: null } : { reason: "spend_rules_missing", how_to_fix: "The owner sets the spending limits." };
      const address = mode === "npx-other-wallet" ? `0x${"1".repeat(40)}` : info.address;
      reply({ content: [{ type: "text", text: "" }], structuredContent: { payer_ready: ready, ...why, address, problems: ["rpc_unreadable"] } });
    });
  }
}

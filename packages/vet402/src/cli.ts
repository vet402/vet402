#!/usr/bin/env node
// npx vet402 check <url> [--json]   read vet402's purchase record (calls vet402.com)
// npx vet402 record <receipt.json> --journal <folder> [--rpc <https url>] [--out <file.html>] [--json]
// npx vet402 lint <url> [options]   unpaid L0 probe of your own URL (no vet402 call, no ledger write)
// npx vet402 audit <path> [--live <url>] [--json]   static scan of local seller code (no network unless --live or --advisories)
// npx vet402 init [--yes | --dry-run] [--file <path>] [--remove] | --mcp   leave a note for AI agents in this project (no network)
// cd ~ && npx -y vet402@latest setup [--yes | --dry-run] [--app <name>] [--per-payment <usd>] [--per-day <usd>] [--allow-host <host>] [--no-approval-link] | --remove   a wallet with limits for the AI apps on this computer
// cd ~ && npx -y vet402@latest wallet [--json] | backup | restore   balance, limits and recovery of that wallet
//   lint exit: 0 pass, 1 fail, 2 unverified, 3 usage error
//   audit exit: 0 no high findings, 1 high or (with --advisories) a published advisory, 3 usage error
//   check: Exit code: 0 ALLOW, 1 BLOCK, 2 WARN or UNKNOWN, 3 usage or network error.
//   init exit: 0 written, nothing to change or --dry-run, 2 not written because nobody agreed, 3 refused, usage or file error
//   setup exit: 0 done, nothing to change or --dry-run, 2 not written because nobody agreed, 3 refused, usage error or not finished
//   wallet exit: 0 read, 2 a part could not be read, 3 no wallet, usage or file error
//   record exit: 0 proven purchase, 1 contradicts, 2 not proven or answer unknown, 3 usage, files or read error
import { check, type CheckResult } from "./check.js";
// lint is loaded only when the lint command runs, so `check` keeps working with an older @vet402/sdk.
import type { LintDeclaration, LintResult } from "./lint.js";
import type { AuditResult } from "./audit.js";
import { INIT_USAGE, runInit } from "./init.js";
import { SETUP_USAGE, WALLET_USAGE, runSetup, runWallet, type SetupDeps } from "./setup.js";
import { runRole } from "./role.js";

const CHECK_USAGE = "usage: npx vet402 check <url> [--json]";
const DAILY_LIMIT_HELP =
  "keyless_daily_limit: the free checks without a key are used up for today on this IP. They come back at 00:00 UTC.\n" +
  "To go on now, create a free key at https://vet402.com/signup and set it as VET402_API_KEY.";
const LINT_USAGE =
  "usage: npx vet402 lint <url> [--method GET|POST] [--pay-to ADDR] [--network NET] [--price-amount AMT] [--price-asset ASSET] [--json]";
const RECORD_USAGE = "usage: npx vet402 record <receipt.json> --journal <folder> [--rpc <https url>] [--out <file.html>] [--json]";
const AUDIT_USAGE = "usage: npx vet402 audit <path> [--live <url>] [--advisories] [--json] [--sarif]";

export function exitCodeOf(r: CheckResult): number {
  if (r.recommendation === "ALLOW") return 0;
  if (r.recommendation === "BLOCK") return 1;
  return 2;
}

export function renderCheck(url: string, r: CheckResult): string {
  if (r.recommendation === "UNKNOWN") return `UNKNOWN  ${url}\n  ${r.reason}`;
  const lines = [`${r.recommendation}  ${url}`];
  if (r.reasonCodes.length > 0) lines.push(`  reasons: ${r.reasonCodes.join(", ")}`);
  if (r.verifiedTerms) {
    const t = r.verifiedTerms;
    lines.push(`  last delivered purchase: pay_to ${t.pay_to} on ${t.network}, ${t.amount} atomic (${t.verified_at})`);
  }
  lines.push(`  record: ${r.evidenceUrl}`);
  return lines.join("\n");
}

export function renderLint(url: string, r: LintResult): string {
  const lines = [`${r.verdict}  ${url}`];
  if (r.reasonCodes.length > 0) lines.push(`  reasons: ${r.reasonCodes.join(", ")}`);
  if (r.failReason) lines.push(`  detail: ${r.failReason}`);
  if (r.httpStatus !== null) lines.push(`  http: ${r.httpStatus}`);
  return lines.join("\n");
}

function flagValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  if (i === -1 || i + 1 >= argv.length) return undefined;
  return argv[i + 1];
}

function parseLintDeclare(argv: string[]): LintDeclaration | undefined {
  const payTo = flagValue(argv, "--pay-to");
  const network = flagValue(argv, "--network");
  const priceAmount = flagValue(argv, "--price-amount");
  const priceAsset = flagValue(argv, "--price-asset");
  const method = flagValue(argv, "--method");
  if (!payTo && !network && !priceAmount && !priceAsset && !method) return undefined;
  return {
    ...(method ? { method } : {}),
    ...(payTo ? { payTo } : {}),
    ...(network ? { network } : {}),
    ...(priceAmount ? { priceAmount } : {}),
    ...(priceAsset ? { priceAsset } : {}),
  };
}

function auditFlags(argv: string[]): { path?: string; liveUrl?: string; sarif: boolean; advisories: boolean; rest: string[] } {
  const rest: string[] = [];
  let path: string | undefined;
  let liveUrl: string | undefined;
  let sarif = false;
  let advisories = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") continue;
    if (a === "--sarif") {
      sarif = true;
      continue;
    }
    if (a === "--advisories") {
      advisories = true;
      continue;
    }
    if (a === "--live") {
      const v = argv[i + 1];
      if (!v) break;
      liveUrl = v;
      i++;
      continue;
    }
    if (a.startsWith("--live=")) {
      liveUrl = a.slice("--live=".length);
      continue;
    }
    if (path === undefined && !a.startsWith("-")) path = a;
    else rest.push(a);
  }
  return { path, liveUrl, sarif, advisories, rest };
}

function lintFlags(argv: string[]): string[] {
  const skip = new Set<string>();
  for (const f of ["--method", "--pay-to", "--network", "--price-amount", "--price-asset"]) {
    const i = argv.indexOf(f);
    if (i !== -1 && i + 1 < argv.length) {
      skip.add(f);
      skip.add(argv[i + 1]);
    }
  }
  return argv.filter((a) => a !== "--json" && !skip.has(a));
}

async function runCheck(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, json: boolean): Promise<number> {
  if (argv.length !== 2) {
    err.write(`${CHECK_USAGE}\n`);
    return 3;
  }
  const url = argv[1];
  try {
    new URL(url);
  } catch {
    err.write(`vet402: not a URL: ${url}\n${CHECK_USAGE}\n`);
    return 3;
  }
  let r: CheckResult;
  try {
    r = await check(url, { apiKey: process.env["VET402_API_KEY"]?.trim() || undefined });
  } catch (e) {
    if (e instanceof Error && e.message === "keyless_daily_limit") {
      err.write(`${DAILY_LIMIT_HELP}\n`);
      return 3;
    }
    err.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 3;
  }
  out.write(json ? `${JSON.stringify(r, null, 2)}\n` : `${renderCheck(url, r)}\n`);
  return exitCodeOf(r);
}

async function runLint(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, json: boolean): Promise<number> {
  const args = lintFlags(argv);
  if (args.length !== 2) {
    err.write(`${LINT_USAGE}\n`);
    return 3;
  }
  const url = args[1];
  const method = flagValue(argv, "--method");
  if (method && method.toUpperCase() !== "GET" && method.toUpperCase() !== "POST") {
    err.write(`vet402: --method must be GET or POST\n${LINT_USAGE}\n`);
    return 3;
  }
  const { lint, lintExitCode } = await import("./lint.js");
  let r: LintResult;
  try {
    r = await lint({ url, declare: parseLintDeclare(argv) });
  } catch (e) {
    err.write(`${e instanceof Error ? e.message : String(e)}\n${LINT_USAGE}\n`);
    return 3;
  }
  out.write(json ? `${JSON.stringify(r, null, 2)}\n` : `${renderLint(url, r)}\n`);
  return lintExitCode(r);
}

async function runAudit(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, json: boolean): Promise<number> {
  const { path, liveUrl, sarif, advisories, rest } = auditFlags(argv);
  if (!path || rest.length > 0) {
    err.write(`${AUDIT_USAGE}\n`);
    return 3;
  }
  if (liveUrl) {
    try {
      new URL(liveUrl);
    } catch {
      err.write(`vet402: not a URL: ${liveUrl}\n${AUDIT_USAGE}\n`);
      return 3;
    }
  }
  const { audit, auditExitCode, renderAuditTable, renderAuditSarif } = await import("./audit.js");
  let lintFn: ((opts: { url: string }) => Promise<LintResult>) | undefined;
  if (liveUrl) {
    const { lint } = await import("./lint.js");
    lintFn = (opts) => lint({ url: opts.url });
  }
  let result: AuditResult;
  try {
    result = await audit({ path, liveUrl, lint: lintFn, advisories });
  } catch (e) {
    err.write(`${e instanceof Error ? e.message : String(e)}\n${AUDIT_USAGE}\n`);
    return 3;
  }
  if (sarif) {
    const pkg = await import("../package.json", { with: { type: "json" } });
    out.write(renderAuditSarif(result, pkg.default.version));
  } else if (json) {
    out.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    out.write(`${renderAuditTable(result)}\n`);
  }
  return auditExitCode(result.findings, result.sdk);
}

export async function main(argv: string[], out = process.stdout, err = process.stderr, deps: SetupDeps = {}): Promise<number> {
  const json = argv.includes("--json");
  const cmd = argv[0];
  if (cmd === "check") return runCheck(argv.filter((a) => a !== "--json"), out, err, json);
  if (cmd === "lint") return runLint(argv, out, err, json);
  if (cmd === "audit") return runAudit(argv.slice(1), out, err, json);
  if (cmd === "init") return runInit(argv.slice(1), out, err);
  if (cmd === "setup") return runSetup(argv.slice(1), out, err, deps);
  if (cmd === "wallet") return runWallet(argv.slice(1), out, err, deps);
  if (cmd === "role") return runRole(argv.slice(1), out, err, { env: deps.env, home: deps.home });
  if (cmd === "record") {
    const { runRecord } = await import("./record.js");
    return runRecord(argv.slice(1), out, err);
  }
  err.write(`${CHECK_USAGE}\n${LINT_USAGE}\n${AUDIT_USAGE}\n${INIT_USAGE}\n${SETUP_USAGE}\n${WALLET_USAGE}\n${RECORD_USAGE}\n`);
  return 3;
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;
  } catch {
    return false;
  }
})();
if (invokedDirectly || /[\\/](vet402|cli\.js)$/.test(process.argv[1] ?? "")) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}

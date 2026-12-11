// Documentation http(s) links. Non-200 is a warning. The process always exits 0.
// Caps the number of requests so a large tree is not fetched all at once.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const parsedMax = Number(process.env.LINK_CHECK_MAX || 200);
const MAX_URLS = Number.isFinite(parsedMax) && parsedMax > 0 ? Math.floor(parsedMax) : 200;
const CONCURRENCY = 4;
const TIMEOUT_MS = 12_000;
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "public", "coverage", "handoffs", "drafts"]);
const SKIP_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "example.com", "example.org", "example.net", "e.com", "your-domain.com"]);

function walkMarkdown(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    let st;
    try {
      st = statSync(path);
    } catch {
      continue;
    }
    if (st.isDirectory()) walkMarkdown(path, out);
    else if (name.endsWith(".md")) out.push(path);
  }
}

function placeholderHost(hostname) {
  if (SKIP_HOSTS.has(hostname)) return true;
  if (hostname === "example" || hostname.endsWith(".example")) return true;
  if (hostname.endsWith(".example.com") || hostname.endsWith(".example.org") || hostname.endsWith(".example.net")) return true;
  return false;
}

function cleanUrl(raw) {
  let url = raw.replace(/[),.;]+$/, "");
  url = url.replace(/(?:%22|%27|%60)+$/i, "");
  url = url.replace(/\\+$/, "");
  if (url.includes("...") || url.includes("<") || url.includes(">") || /[`${}]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (placeholderHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function collectDocUrls(root = ROOT) {
  const files = [];
  for (const name of ["README.md", "CLA.md", "docs", "packages", "examples"]) {
    const path = join(root, name);
    try {
      if (statSync(path).isDirectory()) walkMarkdown(path, files);
      else if (name.endsWith(".md")) files.push(path);
    } catch {
      // missing root is fine
    }
  }
  const urls = new Set();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/https?:\/\/[^\s<>)\]]+/g)) {
      const url = cleanUrl(match[0]);
      if (url) urls.add(url);
    }
  }
  return [...urls].sort();
}

async function statusOf(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "documentation-link-check" },
    });
    return response.status;
  } catch (error) {
    return error instanceof Error ? error.name : "error";
  } finally {
    clearTimeout(timer);
  }
}

function warn(message) {
  process.stdout.write(`::warning::${message.replaceAll("\n", " ")}\n`);
}

async function main() {
  const all = collectDocUrls();
  const checked = all.slice(0, MAX_URLS);
  if (all.length > checked.length) {
    warn(`link-check looked at ${checked.length} of ${all.length} documentation URLs`);
  }
  let bad = 0;
  let index = 0;
  async function worker() {
    for (;;) {
      const current = index;
      index += 1;
      if (current >= checked.length) return;
      const url = checked[current];
      const status = await statusOf(url);
      if (status !== 200) {
        bad += 1;
        warn(`${status} ${url}`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  process.stdout.write(`link-check urls=${checked.length} not_200=${bad}\n`);
}

if (process.argv[1] && process.argv[1].endsWith("link-check.mjs")) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      warn(error instanceof Error ? error.message : String(error));
      process.exit(0);
    });
}

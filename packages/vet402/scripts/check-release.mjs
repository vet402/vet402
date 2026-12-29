// Runs before `npm publish` of this package (prepublishOnly) and stops it when `setup` would not work for the people who
// install it. setup starts a fixed version of @vet402/mcp-server, and both read the wallet through @vet402/sdk/wallet.
// The order of a release: @vet402/sdk, then @vet402/mcp-server, then vet402.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { MCP_SERVER_VERSION, VIEM_VERSION } from "../dist/setup-apps.js";

const WALLET = "./wallet";
const own = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** The published versions that match, or an empty list. An npm that gives no answer stops the release too. */
function view(spec, ...fields) {
  let out;
  try {
    out = execFileSync("npm", ["view", spec, "version", ...fields, "--json", "--prefer-online"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (/\bE404\b/.test(`${e.stdout}${e.stderr}`)) return [];
    throw new Error(`npm view ${spec} gave no answer. Try again when npm can be reached.`);
  }
  if (out.trim() === "") return [];
  return [JSON.parse(out)].flat().map((v) => (typeof v === "string" ? { version: v } : v));
}

const problems = [];
function sdkHasWallet(who, range) {
  if (typeof range !== "string") return problems.push(`${who} does not depend on @vet402/sdk.`);
  const versions = view(`@vet402/sdk@${range}`, "exports");
  const without = versions.filter((v) => !(WALLET in (v.exports ?? {}))).map((v) => v.version);
  if (versions.length === 0) problems.push(`${who} needs @vet402/sdk ${range}, and npm has no such version. Publish @vet402/sdk first.`);
  else if (without.length > 0) problems.push(`${who} accepts @vet402/sdk ${range}, and ${without.join(", ")} has no "${WALLET}".`);
}

try {
  sdkHasWallet(`vet402 ${own.version}`, own.dependencies["@vet402/sdk"]);
  const [server] = view(`@vet402/mcp-server@${MCP_SERVER_VERSION}`, "dependencies");
  if (!server) problems.push(`setup starts @vet402/mcp-server ${MCP_SERVER_VERSION}, and npm does not have it. Publish @vet402/mcp-server first.`);
  else sdkHasWallet(`@vet402/mcp-server ${MCP_SERVER_VERSION}`, server.dependencies?.["@vet402/sdk"]);
  if (view(`viem@${VIEM_VERSION}`).length === 0) problems.push(`setup starts the server with viem ${VIEM_VERSION}, and npm does not have it.`);
} catch (e) {
  problems.push(e.message);
}
if (problems.length > 0) {
  console.error(`vet402 ${own.version} is not ready to be published:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`vet402 ${own.version}: npm has @vet402/mcp-server ${MCP_SERVER_VERSION} and an @vet402/sdk with "${WALLET}".`);

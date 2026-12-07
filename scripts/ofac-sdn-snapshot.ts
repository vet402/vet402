// Refresh or check src/lib/payto-flags/ofac-sdn-snapshot.json (pay_to_flags, observe only).
//
//   npx tsx scripts/ofac-sdn-snapshot.ts --write   read the live OFAC SDN list and rewrite the snapshot
//   npx tsx scripts/ofac-sdn-snapshot.ts --check   read the live list and compare (surface-canary.yml, daily)
//   npx tsx scripts/ofac-sdn-snapshot.ts --check --csv <file>   compare against a local copy (tests)
//
// Exit: 0 same (or written), 1 the live list differs from the snapshot, 2 the list could not be read or parsed.
// Source: https://www.treasury.gov/ofac/downloads/sdn.csv (public, no key). One GET per run.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OFAC_SDN_SOURCE_URL, sdnAddressesFromCsv, type SdnAddress, type SdnSnapshot } from "../src/lib/payto-flags/ofac-sdn";

const SNAPSHOT_PATH = join(process.cwd(), "src/lib/payto-flags/ofac-sdn-snapshot.json");
/** The live list carried about 530 addresses on 2026-12-07. Fewer than this means a broken read, not a delisting. */
const MIN_ADDRESSES = 200;

export function addressesSha256(list: SdnAddress[]): string {
  const lines = list.map((a) => `${a.address}|${a.currency}|${a.entry_id}`).sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

async function readCsv(file: string | undefined): Promise<string> {
  if (file) return readFileSync(file, "utf8");
  const res = await fetch(OFAC_SDN_SOURCE_URL, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const check = args.includes("--check");
  const csvAt = args.indexOf("--csv");
  const csvFile = csvAt >= 0 ? args[csvAt + 1] : undefined;
  if (write === check) {
    console.error("usage: ofac-sdn-snapshot.ts --write | --check [--csv <file>]");
    return 2;
  }
  let csv: string;
  try {
    csv = await readCsv(csvFile);
  } catch (err) {
    console.log(`✖ ofac-sdn: could not read ${csvFile ?? OFAC_SDN_SOURCE_URL} (${err instanceof Error ? err.message : "unknown"})`);
    return 2;
  }
  const addresses = sdnAddressesFromCsv(csv);
  if (addresses.length < MIN_ADDRESSES) {
    console.log(`✖ ofac-sdn: only ${addresses.length} digital currency addresses parsed (expected at least ${MIN_ADDRESSES})`);
    return 2;
  }
  const sha = addressesSha256(addresses);
  const current = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8")) as SdnSnapshot;
  if (check) {
    if (current.addresses_sha256 === sha) {
      console.log(`✔ ofac-sdn: snapshot matches the live list (${addresses.length} addresses, snapshot fetched ${current.fetched_at})`);
      return 0;
    }
    const was = new Set(current.addresses.map((a) => `${a.address}|${a.entry_id}`));
    const now = new Set(addresses.map((a) => `${a.address}|${a.entry_id}`));
    const added = [...now].filter((k) => !was.has(k)).length;
    const removed = [...was].filter((k) => !now.has(k)).length;
    console.log(
      `✖ ofac-sdn: snapshot (fetched ${current.fetched_at}) differs from the live list: +${added} -${removed}. Run npx tsx scripts/ofac-sdn-snapshot.ts --write and push.`,
    );
    return 1;
  }
  const next: SdnSnapshot = {
    list: "ofac_sdn",
    source_url: OFAC_SDN_SOURCE_URL,
    fetched_at: new Date().toISOString(),
    addresses_sha256: sha,
    addresses,
  };
  writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(next, null, 1)}\n`);
  console.log(`✔ ofac-sdn: wrote ${addresses.length} addresses (sha256 ${sha.slice(0, 12)}…)`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.log(`✖ ofac-sdn: ${err instanceof Error ? err.message : "unknown error"}`);
    process.exit(2);
  },
);

import { nameOf, revisionFiles } from "./revision-files.js";
import type { Job, JobRecord, JobStore } from "./run.js";
import type { PayPhase, PullPhase } from "./types.js";

type Hex = `0x${string}`;
type Row = Record<string, unknown>;

const PULL: readonly unknown[] = ["none", "sent", "confirmed", "failed", "unknown"] satisfies PullPhase[];
const PAY: readonly unknown[] = ["none", "sent", "settled", "rejected_before_send", "unknown"] satisfies PayPhase[];

function fields(v: unknown, names: readonly string[]): Row {
  if (typeof v !== "object" || v === null || Object.keys(v).sort().join() !== [...names].sort().join()) throw new Error("store_row_invalid");
  return v as Row;
}
function valid<T>(v: unknown, ok: boolean): T {
  if (!ok) throw new Error("store_row_invalid");
  return v as T;
}
const words = (v: unknown): string => valid(v, typeof v === "string" && v !== "");
const amount = (v: unknown): bigint => BigInt(valid<string>(v, typeof v === "string" && /^(0|[1-9][0-9]{0,77})$/.test(v)));
const txOf = (v: unknown): Hex | null => valid(v, v === null || (typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v)));

function parse(text: string, termsId: string, name: string, rev: number): JobRecord {
  const top = fields(JSON.parse(text), ["v", "terms_id", "rev", "job", "pull", "pay", "returned"]);
  const job = fields(top.job, ["id", "units", "pay_to", "url"]);
  const pull = fields(top.pull, ["phase", "tx", "units"]);
  const pay = fields(top.pay, ["phase", "ref"]);
  const back = fields(top.returned, ["phase", "tx"]);
  valid(top, top.v === 1 && top.terms_id === termsId && top.rev === rev && nameOf(words(job.id)) === name);
  return {
    v: 1,
    rev,
    terms_id: termsId,
    job: { id: words(job.id), units: amount(job.units), pay_to: valid<Hex>(job.pay_to, /^0x[0-9a-fA-F]{40}$/.test(String(job.pay_to))), url: words(job.url) } satisfies Job,
    pull: { phase: valid(pull.phase, PULL.includes(pull.phase)), tx: txOf(pull.tx), units: pull.units === null ? null : amount(pull.units) },
    pay: { phase: valid(pay.phase, PAY.includes(pay.phase)), ref: pay.ref === null ? null : words(pay.ref) },
    returned: { phase: valid(back.phase, PULL.includes(back.phase)), tx: txOf(back.tx) },
  };
}

/** A job store in one folder on one disk: {@link revisionFiles} for jobs. Use one folder for one `termsId`. */
export function fileStore(input: { folder: string; termsId: string }): JobStore {
  const termsId = words(input.termsId);
  const { heads, load, read, write } = revisionFiles(input.folder, (text, name, rev) => parse(text, termsId, name, rev));
  return {
    read,
    compareAndSwap: (expectedRev, next) => write(next.job.id, expectedRev, JSON.stringify(next, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v))),

    async others(id) {
      let spent: bigint | "unknown" = 0n;
      let inFlight = false;
      for (const [name, rev] of heads()) {
        if (name === nameOf(id)) continue;
        const { pull, pay, returned } = load(name, rev);
        if (pull.phase === "none" || pull.phase === "failed") continue;
        // A pull whose outcome is open could be any amount, so the total is not known.
        if (pull.phase !== "confirmed" || pull.units === null) spent = "unknown";
        else if (returned.phase !== "confirmed" && spent !== "unknown") spent += pull.units;
        // With an unknown payment the money counts as spent. Every other open state can still move.
        if (pay.phase === "none" || pay.phase === "sent" || (pay.phase === "rejected_before_send" && returned.phase !== "confirmed")) inFlight = true;
      }
      return { spentUnits: spent, inFlight };
    },
  };
}

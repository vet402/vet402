import { createHash } from "node:crypto";
import { readPaidAnswer } from "../paid-answer.js";
import { judgeDelivery } from "../safe-pay-delivery.js";
import type { DeliveryReader } from "./goal-run.js";
import { nameOf, revisionFiles } from "./revision-files.js";
import type { Job } from "./run.js";

const KEYS = "body_base64,body_sha256,job_id,rev,state,url,v";
const STATES = ["delivered", "not_delivered", "unknown"] as const;
type Row = { v: 1; rev: 1; job_id: string; url: string; state: (typeof STATES)[number]; body_sha256: string; body_base64: string };

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function parse(text: string, name: string, rev: number): Row {
  const r = JSON.parse(text) as Row;
  const ok = typeof r === "object" && r !== null && Object.keys(r).sort().join() === KEYS && r.v === 1 && r.rev === 1 && rev === 1 &&
    typeof r.job_id === "string" && nameOf(r.job_id) === name && typeof r.url === "string" && STATES.includes(r.state) &&
    typeof r.body_base64 === "string" && sha256(Buffer.from(r.body_base64, "base64")) === r.body_sha256;
  if (!ok) throw new Error("delivery_row_invalid");
  return r;
}

/**
 * Keeps the answer to each paid request, one file per job, and says whether it delivered. Give `onAnswer` to `sellerOf`.
 * The first answer stays. An answer that is 202, was cut off or is larger than `maxBodyBytes` is `unknown`, so no other shop is paid for it.
 */
export function deliveryFromAnswer({ folder, maxBodyBytes = 10_485_760, bodyTimeoutMs = 120_000 }: { folder: string; maxBodyBytes?: number; bodyTimeoutMs?: number }): {
  onAnswer: (job: Job, response: Response) => Promise<void>;
  read: DeliveryReader["read"];
  /** The body of the first answer, whatever `read` says about it. Null when no answer is on file. */
  readBody: (jobId: string) => Promise<Uint8Array | null>;
  /** The body by its digest and size. Null when no answer is on file. */
  readAnswer: (jobId: string) => Promise<{ sha256: string; bytes: number } | null>;
} {
  const files = revisionFiles<Row>(folder, parse);
  return {
    async onAnswer(job, response) {
      const { response: answer, reading } = await readPaidAnswer(response, { maxBytes: maxBodyBytes, timeoutMs: bodyTimeoutMs });
      const body = new Uint8Array(await answer.arrayBuffer());
      const whole = reading === "complete" || reading === "empty";
      const { delivered } = judgeDelivery({ status: answer.status, contentType: answer.headers.get("content-type"), body: reading === "empty" ? new Uint8Array() : body }, { mimeType: null, outputSchema: null });
      const state = !whole || answer.status === 202 ? "unknown" : delivered ? "delivered" : "not_delivered";
      const row: Row = { v: 1, rev: 1, job_id: job.id, url: job.url, state, body_sha256: sha256(body), body_base64: Buffer.from(body).toString("base64") };
      await files.write(job.id, null, JSON.stringify(row));
    },
    async read(jobId) {
      const row = await files.read(jobId);
      return row === null ? null : { state: row.state };
    },
    async readBody(jobId) {
      const row = await files.read(jobId);
      return row === null ? null : new Uint8Array(Buffer.from(row.body_base64, "base64"));
    },
    async readAnswer(jobId) {
      const row = await files.read(jobId);
      return row === null ? null : { sha256: row.body_sha256, bytes: Buffer.from(row.body_base64, "base64").length };
    },
  };
}

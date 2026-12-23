/**
 * The seller's answer to a signed payment, read to its end.
 *
 * Headers alone do not show that anything was bought. A connection can break in the middle of the body, the body can
 * be empty, or it can never end. So the body is read here, inside a time and a size limit, before the payment counts
 * as answered. What arrived is always handed back, also when the rest did not. Nothing here throws.
 */

/** Largest answer held in memory. Bytes are counted after decompression. */
export const DEFAULT_MAX_RESPONSE_BYTES = 100 * 1024 * 1024;
/** Longest wait for the whole body, counted from the headers. */
export const DEFAULT_RESPONSE_BODY_TIMEOUT_MS = 120_000;
/** A body this short that holds only white space counts as empty. */
const BLANK_BODY_BYTES = 1_024;

/** "complete": the body ended by itself. "empty": it ended and holds nothing. The rest stopped before the end. */
export type AnswerReading = "complete" | "empty" | "cut" | "late" | "too_large";

export type PaidAnswer = { response: Response; reading: AnswerReading };

/** Reason codes added to a result whose answer did not arrive whole. */
export function answerReasons(reading: AnswerReading): string[] {
  if (reading === "complete") return [];
  if (reading === "empty") return ["answer_empty"];
  return ["answer_incomplete", `answer_${reading}`];
}

export function assertAnswerLimits(input: { maxResponseBytes?: unknown; responseBodyTimeoutMs?: unknown }): void {
  const bad = (v: unknown): boolean => v !== undefined && (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 2_147_483_647);
  if (bad(input.maxResponseBytes)) throw new Error("invalid_max_response_bytes: pass an integer from 1 through 2147483647");
  if (bad(input.responseBodyTimeoutMs)) throw new Error("invalid_response_body_timeout_ms: pass an integer from 1 through 2147483647");
}

function define(target: Response, facts: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(facts)) Object.defineProperty(target, key, { value, configurable: true });
}

/**
 * A Response with the seller's status and headers over bytes that already arrived. `new Response` refuses a body on
 * 204, 205 and 304 and every status outside 200 to 599, so those are built as 200 and then say what the seller said.
 */
export function answerFromBytes(from: Response, chunks: readonly Uint8Array[]): Response {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const body = (): ReadableStream<Uint8Array> | null => {
    if (total === 0) return null;
    let next = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        // A copy, so a reader that takes over the buffer cannot empty the clone's.
        if (next < chunks.length) controller.enqueue(chunks[next++]!.slice());
        else controller.close();
      },
    });
  };
  const headers = new Headers();
  try {
    from.headers.forEach((value, key) => headers.append(key, value));
  } catch {
    // Headers that cannot be copied are the only thing lost.
  }
  const status = typeof from.status === "number" ? from.status : 200;
  const statusText = typeof from.statusText === "string" ? from.statusText : "";
  let out: Response;
  try {
    out = new Response(body(), { status, statusText, headers });
  } catch {
    out = new Response(body(), { status: 200, headers });
    define(out, { status, statusText, ok: status >= 200 && status < 300 });
  }
  define(out, {
    url: typeof from.url === "string" ? from.url : "",
    redirected: from.redirected === true,
    clone: () => answerFromBytes(out, chunks),
  });
  return out;
}

function isBlank(chunks: readonly Uint8Array[], total: number): boolean {
  if (total > BLANK_BODY_BYTES) return false;
  return chunks.every((c) => c.every((b) => b === 0x20 || (b >= 0x09 && b <= 0x0d)));
}

/** Reads the body of one answer. The Response handed back holds everything that arrived. */
export async function readPaidAnswer(
  response: Response,
  limits: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<PaidAnswer> {
  const maxBytes = limits.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const timeoutMs = limits.timeoutMs ?? DEFAULT_RESPONSE_BODY_TIMEOUT_MS;
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), timeoutMs);
  });
  const end = (reading: AnswerReading): PaidAnswer => ({ response: answerFromBytes(response, chunks), reading });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const body = response.body as ReadableStream<Uint8Array> | null | undefined;
    if (body === null) return end("empty");
    if (typeof body?.getReader !== "function") {
      // A fetch of the caller's own that returns no stream.
      const own = response as { arrayBuffer?: () => Promise<ArrayBuffer>; text?: () => Promise<string>; json?: () => Promise<unknown> };
      const whole =
        typeof own.arrayBuffer === "function" ? own.arrayBuffer().then((b) => new Uint8Array(b))
        : typeof own.text === "function" ? own.text().then((t) => new TextEncoder().encode(t))
        : typeof own.json === "function" ? own.json().then((v) => new TextEncoder().encode(v === undefined ? "" : JSON.stringify(v)))
        : null;
      // Nothing to read with, so nothing arrived that anyone can use.
      if (whole === null) return end("empty");
      whole.catch(() => undefined);
      const got = await Promise.race([whole, late]);
      if (got === "late") return end("late");
      total = Math.min(got.byteLength, maxBytes);
      chunks.push(got.subarray(0, total));
      if (got.byteLength > maxBytes) return end("too_large");
      return end(isBlank(chunks, total) ? "empty" : "complete");
    }
    reader = body.getReader();
    for (;;) {
      const reading = reader.read();
      reading.catch(() => undefined);
      const step = await Promise.race([reading, late]);
      if (step === "late") return end("late");
      if (step.done) break;
      const left = maxBytes - total;
      if (step.value.byteLength > left) {
        chunks.push(step.value.slice(0, left));
        return end("too_large");
      }
      total += step.value.byteLength;
      chunks.push(step.value);
    }
    return end(isBlank(chunks, total) ? "empty" : "complete");
  } catch {
    return end("cut");
  } finally {
    clearTimeout(timer);
    reader?.cancel().catch(() => undefined);
  }
}

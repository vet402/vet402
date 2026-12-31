import { readBodyCappedDetailed } from "@/lib/net/read-capped";

export type RelayFetch = (input: string, init?: RequestInit) => Promise<Response>;

export const PROTECT_SIGNUP_RELAY_TIMEOUT_MS = 10_000;
export const PROTECT_SIGNUP_RELAY_MAX_BODY = 65_536;

export async function readCappedText(res: Response, max: number): Promise<string | null> {
  if (max <= 0) return "";
  const read = await readBodyCappedDetailed(res, max + 1);
  if (read.bytes > max || read.error) return null;
  return read.text;
}

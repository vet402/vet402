import { isSecretQueryName } from "@/lib/ids/volatile-query";
import { withHttpsScheme, withoutUrlSecrets } from "@/lib/ids/url-text";

/** What the search route may see: a URL inside the sentence keeps its site and path only. */
export const searchText = withoutUrlSecrets;

/**
 * A user name, a password, and a key or signature in the query are kept out of the request.
 * The rest of the query stays, because it can be part of the listing.
 */
export function urlOf(text: string): URL | null {
  // A URL copied out of a page's source has &amp; where the address has &.
  const v = withHttpsScheme(text.replace(/&amp;/gi, "&"));
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return null;
  if (/\s/.test(v)) return null;
  try {
    const u = new URL(v);
    u.username = "";
    u.password = "";
    u.hash = "";
    for (const name of [...u.searchParams.keys()]) {
      if (isSecretQueryName(name)) u.searchParams.delete(name);
    }
    return u;
  } catch {
    return null;
  }
}

/** The text of a link such as /?q=weather, as it may stand in the page: a URL without its secrets, or a job in words. */
export function typedNeed(text: string): string {
  const trimmed = text.trim();
  return urlOf(trimmed)?.href ?? searchText(trimmed);
}

/** Where the home page sends an address that holds a key: the same page without it. Null when the address is clean. */
export function cleanHomeAddress(params: Record<string, string | string[] | undefined>): string | null {
  const jobs = [params.q ?? []].flat();
  const need = typedNeed(jobs[0] ?? "");
  // A pasted URL may be unescaped, and then the names after its first & become names of this page.
  const kept = Object.entries(params).filter(([name]) => name !== "q" && !isSecretQueryName(name.replace(/^(?:amp;)+/i, "")));
  const dropped = Object.keys(params).length - kept.length > ("q" in params ? 1 : 0);
  if (!dropped && jobs.length < 2 && (jobs[0] ?? "").trim() === need) return null;
  const next = new URLSearchParams(kept.flatMap(([name, value]) => [value ?? []].flat().map((v) => [name, v])));
  if (need.length >= 3) next.set("q", need);
  return next.size > 0 ? `/?${next}` : "/";
}

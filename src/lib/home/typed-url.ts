import { isSecretQueryName } from "@/lib/ids/volatile-query";
import { withHttpsScheme, withoutUrlSecrets } from "@/lib/ids/url-text";

/** What the search route may see: a URL inside the sentence keeps its site and path only. */
export const searchText = withoutUrlSecrets;

/**
 * A user name, a password, and a key or signature in the query are kept out of the request.
 * The rest of the query stays, because it can be part of the listing.
 */
export function urlOf(text: string): URL | null {
  const v = withHttpsScheme(text);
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

/** Where /?q= goes when the job in it holds a key: the same page without it. Null when the address is clean. */
export function cleanJobAddress(job: string): string | null {
  const need = typedNeed(job);
  if (job.trim() === need) return null;
  return need.length >= 3 ? `/?q=${encodeURIComponent(need)}` : "/";
}

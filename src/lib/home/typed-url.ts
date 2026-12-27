import { VOLATILE_QUERY_KEYS } from "@/lib/ids/volatile-query";
import { withoutUrlSecrets } from "@/lib/ids/url-text";
import { withHttpsScheme } from "@/components/site/home/PasteCheck";

/** What the search route may see: a URL inside the sentence keeps its site and path only. */
export const searchText = withoutUrlSecrets;

/** Query names that hold a secret and are not part of a listing. */
const SECRET_QUERY_KEYS = new Set(["access_token", "auth", "authorization", "bearer", "password", "passwd", "pwd", "secret", "api-key", "x-api-key"]);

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
      const key = name.toLowerCase();
      if (VOLATILE_QUERY_KEYS.has(key) || SECRET_QUERY_KEYS.has(key)) u.searchParams.delete(name);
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

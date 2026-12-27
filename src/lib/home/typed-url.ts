import { VOLATILE_QUERY_KEYS } from "@/lib/ids/volatile-query";
import { withoutUrlSecrets } from "@/lib/ids/url-text";
import { withHttpsScheme } from "@/components/site/home/PasteCheck";

/** Takes a user name and password out of any URL inside a sentence. */
export function withoutCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1");
}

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

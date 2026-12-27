import { VOLATILE_QUERY_KEYS } from "@/lib/ids/volatile-query";
import { withHttpsScheme } from "@/components/site/home/PasteCheck";

/** Takes a user name and password out of any URL inside a sentence. */
export function withoutCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1");
}

/** What the search route may see: no user name or password, no key or signature from a URL's query, no fragment. */
export function searchText(text: string): string {
  return withoutCredentials(text)
    .replace(/(^|\s)[^\s/:@]+:[^\s/@]+@(?=[^\s/]+\.[^\s/])/g, "$1")
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, (raw) => {
      const u = urlOf(raw);
      if (!u) return raw;
      u.hash = "";
      for (const name of [...u.searchParams.keys()]) if (VOLATILE_QUERY_KEYS.has(name.toLowerCase())) u.searchParams.delete(name);
      return u.href;
    });
}

/** A user name and password typed with the URL are kept out of the request. The query stays, because it can be part of the listing. */
export function urlOf(text: string): URL | null {
  const v = withHttpsScheme(text);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return null;
  if (/\s/.test(v)) return null;
  try {
    const u = new URL(v);
    u.username = "";
    u.password = "";
    return u;
  } catch {
    return null;
  }
}

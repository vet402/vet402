import { withHttpsScheme } from "@/components/site/home/PasteCheck";

/** Takes a user name and password out of any URL inside a sentence. */
export function withoutCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1");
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

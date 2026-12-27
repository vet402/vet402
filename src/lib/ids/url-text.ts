// No imports here: the browser uses this file too.

/**
 * A sentence that may hold a URL, without what a URL can hide: a user name, a password, a query and a fragment.
 * The site and the path stay, because they say what was asked for.
 */
export function withoutUrlSecrets(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, "$1")
    .replace(/[^\s/:@]+:[^\s/@]*@(?=\S)/g, "")
    .replace(/(:\/\/[^\s?#]*)[?#]\S*/g, "$1")
    .replace(/\?[^\s=?]+=\S*/g, "");
}

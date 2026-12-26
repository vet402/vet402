/**
 * Test-only: remap a public seller URL to the local TLS seller (vet402 checks the public host).
 */
const raw = process.env.VOUCH_TEST_SELLER_REMAP ?? "";
const arrow = raw.indexOf("->");
if (arrow > 0) {
  const from = raw.slice(0, arrow);
  const to = raw.slice(arrow + 2);
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(from)) {
      return realFetch(to + url.slice(from.length), init);
    }
    return realFetch(input, init);
  };
}
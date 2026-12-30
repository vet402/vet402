/** Shared constants: public-looking seller host, routed to loopback in custom fetch. */
export const SELLER_HOST = "c3-vet402-fixture.example";
export const RESOURCE_ID = "a".repeat(64);

export const PAYMENT_REQUIRED = {
  x402Version: 2,
  resource: {
    url: `https://${SELLER_HOST}/seller`,
    description: "C3 empty seller",
    mimeType: "application/json",
  },
  accepts: [
    {
      scheme: "exact",
      network: "eip155:84532",
      amount: "1000",
      asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      payTo: "0x00000000000000000000000000000000000000a1",
      maxTimeoutSeconds: 300,
      extra: { name: "TransferWithAuthorization", version: "2" },
    },
  ],
};

const PAYMENT_HEADER_NAMES = new Set([
  "payment-signature",
  "x-payment",
  "x-payment-signature",
]);

export function countPaymentHeaders(request) {
  let n = 0;
  const headers =
    request.headers instanceof Headers
      ? request.headers
      : new Headers(request.headers ?? {});
  for (const [key] of headers) {
    if (PAYMENT_HEADER_NAMES.has(key.toLowerCase())) n += 1;
  }
  return n;
}
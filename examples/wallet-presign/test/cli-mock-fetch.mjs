const presignBody = {
  resource_url: "https://api.example.com/v1/cli-fixture",
  recommendation: "BLOCK",
  reason_codes: ["l1_paid_not_delivered", "l1_never_delivered"],
  accepts: [
    {
      index: 0,
      readable: true,
      scheme: "exact",
      network: "eip155:42161",
      asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      amount: "100",
      pay_to: "0x0000000000000000000000000000000000000e05",
      terms_match: false,
      reason_codes: ["payee_mismatch"],
    },
  ],
  matching_accepts: [],
};

globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith("/api/v1/check/presign")) {
    return Response.json(presignBody);
  }
  if (url.endsWith("/api/v1/policy/intent.json")) {
    return Response.json({ spec: "vet402-intent-policy", allow: [] });
  }
  throw new Error(`unexpected fetch ${url}`);
};
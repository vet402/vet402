const usedNonces = new Set();
export async function charge(req, settle) {
  const nonce = req.header("payment-nonce");
  if (usedNonces.has(nonce)) return { error: "payment_already_used" };
  usedNonces.add(nonce);
  await settle(req);
  return { ok: true };
}
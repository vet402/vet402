export async function handler(req, res, facilitator) {
  await facilitator.settle(req);
  if (!req.body.q) return res.status(400).json({ error: "missing q" });
  return res.json({ ok: true });
}
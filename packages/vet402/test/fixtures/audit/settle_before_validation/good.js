export async function handler(req, res, facilitator) {
  if (!req.body.q) return res.status(400).json({ error: "missing q" });
  await facilitator.settle(req);
  return res.json({ ok: true });
}
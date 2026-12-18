export async function go(req, res, settle) {
  try {
    await settle(req);
  } catch (e) {
  res.status(502).json({ error: "settle_failed" });
  return;
  }
  res.json({ data: "ok" });
}
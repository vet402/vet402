export function wall(req, res) {
  res.status(402);
  res.json({ accepts: [{ amount: "1" }] });
}
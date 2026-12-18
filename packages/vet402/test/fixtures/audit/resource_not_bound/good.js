export function wall(req, res) {
  const resource = `https://seller.example${req.path}`;
  res.status(402).json({ resource, accepts: [{ amount: "1" }] });
}
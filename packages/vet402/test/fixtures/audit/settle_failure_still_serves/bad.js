export async function go(req, res, settle) {
  try {
    await settle(req);
  } catch (e) {
    await settle(req);
    res.json({ data: "leaked" });
  }
}
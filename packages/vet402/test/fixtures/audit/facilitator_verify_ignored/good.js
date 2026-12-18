export async function paid(req, client) {
  const v = await client.verify(req);
  if (!v.isValid) return { error: "invalid" };
  await client.settle(req);
  return v;
}
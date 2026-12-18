export async function paid(req, client) {
  const v = await client.verify(req);
  await client.settle(req);
  return v;
}
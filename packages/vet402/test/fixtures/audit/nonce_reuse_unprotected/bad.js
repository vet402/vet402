export async function charge(req, store, settle) {
  await settle(req);
  return { ok: true };
}
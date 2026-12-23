// Preloaded with `node --import`. Sends every fetch of this process to the test's world (relayWorld) and nowhere else.
import http from "node:http";
import https from "node:https";

const relay = process.env.WORLD_RELAY;
if (!relay) throw new Error("WORLD_RELAY is not set");
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const headers = new Headers(req.headers);
  headers.set("x-relay-url", req.url);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  return realFetch(relay, { method: req.method, headers, body, signal: init?.signal, redirect: "manual" });
};
// Libraries that do not use fetch would leave the test. Nothing here needs them.
for (const mod of [http, https]) {
  mod.request = mod.get = () => {
    throw new Error("blocked: this test allows no other network access");
  };
}

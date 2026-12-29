// Loaded with --import: writes down every connection of a process to a place that is not this computer, and refuses it.
import { appendFileSync } from "node:fs";
import { Socket, isIP } from "node:net";

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = o === null || typeof o !== "object" ? (typeof args[1] === "string" ? args[1] : "localhost") : o.path ? "localhost" : (o.host ?? "localhost");
  const local = host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
  if (process.env["VET402_TEST_CONNECTIONS"]) appendFileSync(process.env["VET402_TEST_CONNECTIONS"], `${local ? "local" : "OUTSIDE"} ${host}\n`);
  if (local) return connect.apply(this, args);
  process.nextTick(() => this.destroy(Object.assign(new Error("blocked by the test"), { code: "ECONNREFUSED" })));
  return this;
};

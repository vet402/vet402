import { paymentMiddleware } from "@x402/express";
export const cfg = {
  payTo: process.env.PAY_TO,
  network: "eip155:8453",
};
paymentMiddleware({ "GET /": { accepts: [cfg] } }, null);
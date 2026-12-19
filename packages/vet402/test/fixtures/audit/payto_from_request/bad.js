import { paymentMiddleware } from "@x402/express";
export const cfg = {
  payTo: req.body.payTo,
  network: "eip155:8453",
};
paymentMiddleware({ "GET /": { accepts: [cfg] } }, null);
import { paymentMiddleware } from "@x402/express";
export const cfg = {
  payTo: req.body.payTo,
  network: req.query.network,
};
paymentMiddleware({ "GET /": { accepts: [cfg] } }, null);
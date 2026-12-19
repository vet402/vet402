import { paymentMiddleware } from "@x402/express";
paymentMiddleware(
  {
    "GET /": {
      accepts: [{ payTo: process.env.PAY_TO, maxAmountRequired: req.query.amount, network: "eip155:8453" }],
    },
  },
  null,
);
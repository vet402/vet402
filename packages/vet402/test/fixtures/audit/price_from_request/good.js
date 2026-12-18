import { paymentMiddleware } from "@x402/express";
paymentMiddleware(
  {
    "GET /": {
      accepts: [
        {
          payTo: process.env.PAY_TO,
          maxAmountRequired: "1000000",
          network: "eip155:8453",
        },
      ],
    },
  },
  null,
);
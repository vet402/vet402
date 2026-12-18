import { paymentMiddleware } from "@x402/express";
paymentMiddleware(
  {
    "GET /": {
      accepts: [
        {
          payTo: process.env.PAY_TO,
          maxAmountRequired: process.env.PRICE_UNITS,
          network: "eip155:8453",
        },
      ],
    },
  },
  null,
);
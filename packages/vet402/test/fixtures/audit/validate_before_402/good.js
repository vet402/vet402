import { paymentMiddleware } from "@x402/express";
paymentMiddleware({}, null);
function validate(req) {
  return req.body;
}
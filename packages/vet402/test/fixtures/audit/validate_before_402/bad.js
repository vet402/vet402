import { paymentMiddleware } from "@x402/express";
function validateBody(req) {
  return req.body;
}
const app = { use() {} };
app.use(paymentMiddleware({}, null));
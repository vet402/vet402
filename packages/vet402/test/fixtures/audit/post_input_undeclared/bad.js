import { paymentMiddleware } from "@x402/express";
export const app = {
  post(path, handler) {
    return handler;
  },
};
app.post("/v1/run", () => {});
paymentMiddleware({ "POST /v1/run": { accepts: {} } }, null);
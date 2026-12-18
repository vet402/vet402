import express from "express";
import { paymentMiddleware } from "@x402/express";
const app = express();
app.use(paymentMiddleware({ "GET /paid": { accepts: {} } }, null));
app.get("/paid", (req, res) => res.json({ secret: true }));
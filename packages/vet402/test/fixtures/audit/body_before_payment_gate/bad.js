import express from "express";
import { paymentMiddleware } from "@x402/express";
const app = express();
app.get("/paid", (req, res) => res.json({ secret: true }));
app.use(paymentMiddleware({}, null));
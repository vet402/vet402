// The SDK remembers a payment whose result is unclear for the whole process, so a second call for the same
// request does not sign again (0.13.0). Each test here stands for its own process, so that memory starts empty.
import { beforeEach } from "node:test";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";

beforeEach(() => resetPaymentGuardForTests());

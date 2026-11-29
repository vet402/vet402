import assert from "node:assert/strict";
import { test } from "node:test";
import { emailDomainMatchesSellerHost } from "@/lib/observatory/seller-self-exclusion";

test("email domain parent matches seller host", () => {
  assert.equal(emailDomainMatchesSellerHost("ops@acme.io", "api.acme.io"), true);
});

test("gmail does not match arbitrary seller host", () => {
  assert.equal(emailDomainMatchesSellerHost("user@gmail.com", "api.example.com"), false);
});

test("same domain matches", () => {
  assert.equal(emailDomainMatchesSellerHost("a@example.com", "example.com"), true);
});
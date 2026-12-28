// Home try box: 16px type and 44px+ tap targets at every breakpoint.
import { test } from "node:test";
import { assertHomeTryInputSizing } from "./helpers/assert-home-try-input-sizing";

test("try input stays at least 16px and 44px in every breakpoint", () => {
  assertHomeTryInputSizing();
});
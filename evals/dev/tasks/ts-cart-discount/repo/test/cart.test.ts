import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal } from "../src/cart.ts";

test("a ten percent discount", () => {
  assert.equal(cartTotal([{ name: "tea", cents: 350, quantity: 2 }], 10), 630);
});

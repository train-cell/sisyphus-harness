import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal } from "../src/cart.ts";

const basket = [{ name: "pen", cents: 250, quantity: 4 }];

test("a discount above 100 percent cannot make the total negative", () => {
  assert.equal(cartTotal(basket, 150), 0);
});

test("a negative discount is not a surcharge", () => {
  assert.equal(cartTotal(basket, -10), 1000);
});

test("discounts round to whole cents", () => {
  assert.equal(cartTotal([{ name: "gum", cents: 999, quantity: 1 }], 10), 899);
});

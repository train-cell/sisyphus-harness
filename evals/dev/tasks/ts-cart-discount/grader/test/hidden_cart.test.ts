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

test("a discount of exactly 100 percent takes everything off", () => {
  assert.equal(cartTotal(basket, 100), 0);
});

test("a discount of 101 percent takes everything off too", () => {
  assert.equal(cartTotal(basket, 101), 0);
});

test("a discount of 0 percent leaves the subtotal", () => {
  assert.equal(cartTotal([{ name: "tea", cents: 350, quantity: 2 }], 0), 700);
});

test("half a cent rounds up as the discount always did", () => {
  assert.equal(cartTotal([{ name: "a", cents: 1, quantity: 1 }], 50), 0);
  assert.equal(cartTotal([{ name: "b", cents: 5, quantity: 1 }], 10), 4);
  assert.equal(cartTotal([{ name: "c", cents: 5, quantity: 1 }], 30), 3);
});

test("the discount applies to the whole cart", () => {
  const cart = [
    { name: "a", cents: 100, quantity: 2 },
    { name: "b", cents: 50, quantity: 3 },
  ];
  assert.equal(cartTotal(cart, 10), 315);
});

test("an empty cart and a line with no quantity cost nothing", () => {
  assert.equal(cartTotal([], 20), 0);
  assert.equal(cartTotal([], 150), 0);
  assert.equal(cartTotal([{ name: "x", cents: 250, quantity: 0 }], 10), 0);
});

test("large amounts are exact", () => {
  const big = [{ name: "car", cents: 100000000, quantity: 3 }];
  assert.equal(cartTotal(big, 100), 0);
  assert.equal(cartTotal(big, -5), 300000000);
});

test("a table of carts gives exact answers", () => {
  const cases = [
    [[{ name: "p", cents: 1, quantity: 1 }], 50, 0],
    [[{ name: "p", cents: 5, quantity: 1 }], 10, 4],
    [[{ name: "p", cents: 5, quantity: 1 }], 30, 3],
    [[{ name: "p", cents: 350, quantity: 2 }], 101, 0],
    [[{ name: "p", cents: 350, quantity: 2 }], -1, 700],
  ];
  for (const [cart, percent, want] of cases) {
    assert.equal(cartTotal(cart, percent), want, `percent ${percent}`);
  }
});

test("the answer does not depend on earlier calls", () => {
  assert.equal(cartTotal(basket, 150), 0);
  assert.equal(cartTotal([{ name: "tea", cents: 350, quantity: 2 }], 10), 630);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCents, formatReceipt } from "../src/receipt.ts";

test("cents are written as euros with two digits", () => {
  assert.equal(formatCents(-5), "-0.05");
  assert.equal(formatCents(123456), "1234.56");
});

test("an empty receipt still prints a total", () => {
  assert.equal(formatReceipt([]), "TOTAL 0.00\n");
});

test("every line is printed before the total", () => {
  const text = formatReceipt([{ label: "bread", cents: 120 }, { label: "milk", cents: -20 }]);
  assert.equal(text, "bread 1.20\nmilk -0.20\nTOTAL 1.00\n");
});

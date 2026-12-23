import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCents, formatLine, formatReceipt, formatTotal } from "../src/receipt.ts";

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

test("the line and total helpers are exported", () => {
  assert.equal(formatLine({ label: "tea", cents: 350 }), "tea 3.50");
  assert.equal(formatTotal([{ label: "tea", cents: 350 }]), "TOTAL 3.50");
});

test("a label with spaces is printed as it is", () => {
  assert.equal(formatReceipt([{ label: " tea ", cents: 350 }]), " tea  3.50\nTOTAL 3.50\n");
});

test("formatLine prints one line, negative and zero included", () => {
  assert.equal(formatLine({ label: "milk", cents: -20 }), "milk -0.20");
  assert.equal(formatLine({ label: "x", cents: 0 }), "x 0.00");
});

test("formatTotal adds the signed cents of every line", () => {
  assert.equal(formatTotal([{ label: "a", cents: 120 }, { label: "b", cents: -20 }]), "TOTAL 1.00");
  assert.equal(formatTotal([{ label: "r", cents: -5 }]), "TOTAL -0.05");
  assert.equal(formatTotal([]), "TOTAL 0.00");
});

test("a receipt of only negative lines has a negative total", () => {
  assert.equal(formatReceipt([{ label: "refund", cents: -250 }]), "refund -2.50\nTOTAL -2.50\n");
});

test("formatCents keeps its name and its output", () => {
  assert.equal(formatCents(0), "0.00");
  assert.equal(formatCents(100), "1.00");
});

test("a table of receipts gives exact text", () => {
  const cases = [
    [[], "TOTAL 0.00\n"],
    [[{ label: "x", cents: 0 }], "x 0.00\nTOTAL 0.00\n"],
    [[{ label: "tea", cents: 350 }], "tea 3.50\nTOTAL 3.50\n"],
    [[{ label: "bread", cents: 120 }, { label: "milk", cents: -20 }], "bread 1.20\nmilk -0.20\nTOTAL 1.00\n"],
    [[{ label: "a", cents: 1 }], "a 0.01\nTOTAL 0.01\n"],
    [[{ label: "a", cents: -1 }], "a -0.01\nTOTAL -0.01\n"],
    [[{ label: "a", cents: 100 }, { label: "b", cents: 100 }, { label: "c", cents: 100 }], "a 1.00\nb 1.00\nc 1.00\nTOTAL 3.00\n"],
    [[{ label: "pen", cents: 99999 }], "pen 999.99\nTOTAL 999.99\n"],
    [[{ label: "big", cents: 123456789 }], "big 1234567.89\nTOTAL 1234567.89\n"],
    [[{ label: "a", cents: 5 }, { label: "b", cents: -10 }, { label: "c", cents: 7 }], "a 0.05\nb -0.10\nc 0.07\nTOTAL 0.02\n"],
    [[{ label: "refund", cents: -250 }], "refund -2.50\nTOTAL -2.50\n"],
    [[{ label: "καφές", cents: 250 }], "καφές 2.50\nTOTAL 2.50\n"],
    [[{ label: "tea ", cents: 5 }], "tea  0.05\nTOTAL 0.05\n"],
    [[{ label: "a", cents: 0 }, { label: "b", cents: 0 }], "a 0.00\nb 0.00\nTOTAL 0.00\n"],
    [[{ label: "x", cents: -5 }, { label: "y", cents: -5 }], "x -0.05\ny -0.05\nTOTAL -0.10\n"],
  ];
  for (const [lines, want] of cases) {
    assert.equal(formatReceipt(lines), want, `receipt of ${lines.length} line(s)`);
  }
});

test("a receipt that is not a list is an error", () => {
  assert.throws(() => formatReceipt(null));
});

test("spaces inside a label are kept as they are", () => {
  assert.equal(formatReceipt([{ label: "a  b", cents: 100 }]), "a  b 1.00\nTOTAL 1.00\n");
});

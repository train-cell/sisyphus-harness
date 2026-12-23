import { test } from "node:test";
import assert from "node:assert/strict";
import { formatReceipt } from "../src/receipt.ts";

test("one line and its total", () => {
  assert.equal(formatReceipt([{ label: "tea", cents: 350 }]), "tea 3.50\nTOTAL 3.50\n");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { monthTotal } from "../src/total.js";

test("only the entries of the asked month are added", () => {
  const entries = [
    { month: "2026-01", cents: 150 },
    { month: "2026-01", cents: 250 },
    { month: "2026-02", cents: 999 },
  ];
  assert.equal(monthTotal(entries, "2026-01"), 400);
});

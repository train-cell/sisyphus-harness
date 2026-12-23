import { test } from "node:test";
import assert from "node:assert/strict";
import { throttle } from "../src/timing.ts";

test("throttle drops a second quick call", () => {
  const calls = [];
  const once = throttle((n) => calls.push(n), 1000);
  once(1);
  once(2);
  assert.deepEqual(calls, [1]);
});

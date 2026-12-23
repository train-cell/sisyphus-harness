import { test } from "node:test";
import assert from "node:assert/strict";
import { debounce, throttle } from "../src/timing.ts";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("debounce runs once after the last call and again for later calls", async () => {
  const calls = [];
  const bump = debounce((n) => calls.push(n), 20);
  bump(1);
  bump(2);
  bump(3);
  await wait(60);
  assert.deepEqual(calls, [3]);
  bump(4);
  await wait(60);
  assert.deepEqual(calls, [3, 4]);
});

test("throttle lets a call through once the window has passed", async () => {
  const calls = [];
  const slow = throttle((n) => calls.push(n), 20);
  slow(1);
  slow(2);
  await wait(30);
  slow(3);
  assert.deepEqual(calls, [1, 3]);
});

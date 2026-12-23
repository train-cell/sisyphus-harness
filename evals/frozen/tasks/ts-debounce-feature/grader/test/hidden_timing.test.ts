import { test } from "node:test";
import assert from "node:assert/strict";
import { debounce, throttle } from "../src/timing.ts";

test("debounce runs once, ms after the last call", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const bump = debounce((n) => calls.push(n), 20);
  bump(1);
  t.mock.timers.tick(10);
  bump(2);
  t.mock.timers.tick(19);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [2]);
});

test("a burst of calls runs fn once with the last arguments", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const bump = debounce((n) => calls.push(n), 20);
  bump(1);
  bump(2);
  bump(3);
  t.mock.timers.tick(20);
  assert.deepEqual(calls, [3]);
  t.mock.timers.tick(100);
  assert.deepEqual(calls, [3]);
});

test("a call after the run starts a new wait", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const bump = debounce((n) => calls.push(n), 20);
  bump(1);
  t.mock.timers.tick(20);
  assert.deepEqual(calls, [1]);
  bump(2);
  t.mock.timers.tick(19);
  assert.deepEqual(calls, [1]);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [1, 2]);
});

test("nothing runs when nothing is called", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  debounce((n) => calls.push(n), 20);
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, []);
});

test("the wait is the given number of milliseconds", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const bump = debounce((n) => calls.push(n), 500);
  bump(1);
  t.mock.timers.tick(499);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [1]);
});

test("several arguments are passed on in order", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = [];
  const send = debounce((a, b) => seen.push([a, b]), 5);
  send("x", 2);
  t.mock.timers.tick(5);
  assert.deepEqual(seen, [["x", 2]]);
});

test("calls ten milliseconds apart keep postponing the run", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const bump = debounce((n) => calls.push(n), 20);
  for (let i = 1; i <= 10; i++) {
    bump(i);
    t.mock.timers.tick(10);
  }
  assert.deepEqual(calls, []);
  t.mock.timers.tick(10);
  assert.deepEqual(calls, [10]);
});

test("throttle lets a call through once the window has passed", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10000 });
  const calls = [];
  const slow = throttle((n) => calls.push(n), 20);
  slow(1);
  slow(2);
  assert.deepEqual(calls, [1]);
  t.mock.timers.tick(30);
  slow(3);
  assert.deepEqual(calls, [1, 3]);
});

test("throttle lets a call through exactly ms after the last one", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10000 });
  const calls = [];
  const slow = throttle((n) => calls.push(n), 20);
  slow(1);
  t.mock.timers.tick(20);
  slow(2);
  t.mock.timers.tick(19);
  slow(3);
  assert.deepEqual(calls, [1, 2]);
  t.mock.timers.tick(1);
  slow(4);
  assert.deepEqual(calls, [1, 2, 4]);
});

test("two debounced functions keep their own waits", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = [];
  const second = [];
  const one = debounce((n) => first.push(n), 20);
  const two = debounce((n) => second.push(n), 20);
  one(1);
  t.mock.timers.tick(10);
  two(2);
  t.mock.timers.tick(10);
  assert.deepEqual(first, [1]);
  assert.deepEqual(second, []);
  t.mock.timers.tick(10);
  assert.deepEqual(second, [2]);
  assert.deepEqual(first, [1]);
});

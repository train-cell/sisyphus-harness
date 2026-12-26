// Closes a world: nothing that its programs stand on can be changed any more. `play.mjs` closes the world of the page with it, so the page
// cannot change what this check works with, and then its own world, so a page that gets hold of a thing of it cannot change the answer.
(() => {
  const world = globalThis;
  const kinds = [
    () => 1,
    async () => 1,
    function* () {
      yield 1;
    },
    async function* () {
      yield 1;
    },
  ];
  // The word above every function makes a program from a text. The page hears that it may not, and in our own world there is nothing there.
  const value = world.parts?.makesProgram;
  for (const kind of kinds)
    Object.defineProperty(Object.getPrototypeOf(kind), "constructor", { value });
  const next = (list) => Object.getPrototypeOf(list[Symbol.iterator]());
  const steps = [[], new Map(), new Set(), "", "".matchAll(/./g)].map(next);
  const errors = [Error, TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError];
  const makers = [
    Object,
    Array,
    String,
    Number,
    Boolean,
    Symbol,
    Map,
    Set,
    WeakMap,
    RegExp,
    Promise,
  ];
  const calls = Object.getPrototypeOf(Object);
  // An own `toString` or `name` is the good right of every object. Without this a locked one above it would forbid it.
  for (const one of [Object, ...errors].map(({ prototype }) => prototype))
    for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(one)))
      if (value !== undefined)
        Object.defineProperty(one, name, {
          get: () => value,
          set(own) {
            if (this !== one)
              Object.defineProperty(this, name, {
                value: own,
                writable: true,
                enumerable: true,
                configurable: true,
              });
          },
        });
  const all = [...makers, ...errors];
  for (const one of [...all, ...all.map(({ prototype }) => prototype), ...steps])
    Object.freeze(one);
  for (const one of [Object.getPrototypeOf(steps[0]), calls, Reflect, JSON, Proxy, Math])
    Object.freeze(one);
  // The words of an error are made with what stands under this name.
  Object.defineProperty(world, "Error", { writable: false, configurable: false });
})();

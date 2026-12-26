// Closes the world of the page: none of the parts can be seen from it, and nothing that they work with can be changed. It leaves the only way
// to them in their place, and `play.mjs` takes it from there.
((parts) => {
  const world = globalThis;
  // A browser does not stop its page for these, and here nothing could end the wait.
  delete world.Atomics;
  delete world.WebAssembly;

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

  const { stringify, parse } = JSON;
  const acts = {
    ...parts.acts,
    strangers(texts) {
      parts.strangers = texts;
    },
    /** What has fallen, in words that `play.mjs` looks at. A look at it can start code of the page, so it happens here, where time ends. */
    fallen(error) {
      if (parts.isRefusal(error)) throw error;
      try {
        const [, word = ""] = /^([\w$]+) is not defined$/.exec(error.message) ?? [];
        return [String(error.name), parts.placeOf(error.stack), parts.missing(word)];
      } catch {
        // intentionally ignored: whoever throws something that breaks when it is looked at gets no name for it
        return ["", "", null];
      }
    },
  };
  const port = {
    act: null,
    ask(key, name, given) {
      delete world[key];
      const { act } = port;
      port.act = null;
      let answer = null;
      try {
        answer = acts[name](...parse(given), ...(act === null ? [] : [act])) ?? null;
      } catch (error) {
        if (!parts.isRefusal(error)) throw error;
        parts.keep(error);
      }
      return stringify({ answer, fault: parts.fault() });
    },
  };
  world.parts = port;
})(globalThis.parts);

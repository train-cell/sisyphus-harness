// Takes the parts out of the sight of the page. It leaves the only way to them in their place, and `play.mjs` takes it from there.
((parts) => {
  const world = globalThis;
  // A browser does not stop its page for these, and here nothing could end the wait.
  delete world.Atomics;
  delete world.WebAssembly;
  // This one starts code of the page when the memory is cleaned, where no time ends.
  delete world.FinalizationRegistry;

  const { stringify, parse } = JSON;
  const acts = {
    ...parts.acts,
    strangers(texts) {
      parts.strangers = texts;
    },
    onlyDanger: parts.hearOnlyDanger,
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

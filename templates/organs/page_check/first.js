// What the parts of this check share. `last.js` takes it away before the first script of the page works.
globalThis.parts = (() => {
  // A refusal is known by itself and not by a word on it: a page can catch an error and change it, and it can make one that looks the same.
  const said = new WeakMap();
  const kept = [];
  const isDanger = (code) => code === "ERR_PAGE_OUTSIDE" || code === "ERR_PAGE_UNSAFE";
  let onlyDanger = false;
  // The parts stand between the script of the page and the place where something is refused.
  Error.stackTraceLimit = 30;
  const placeOf = (stack) => {
    const at = /\bpage-(\d{1,4}):(\d{1,5})/.exec(String(stack));
    return at === null ? "" : ` in line ${at[2]} of script ${at[1]}`;
  };
  return {
    placeOf,
    refuse(code, text) {
      const error = new Error("this page is refused");
      said.set(error, { code, text: `${text}${placeOf(error.stack)}` });
      return error;
    },
    isRefusal: (error) => said.has(error),
    /** Where in the page the reader was. */
    add(error, place) {
      said.get(error).text += place;
    },
    // What is refused is kept, because the page could catch it. The first one counts.
    keep(error) {
      kept.push(said.get(error));
      return error;
    },
    fault: () => kept.find((one) => !onlyDanger || isDanger(one.code)) ?? null,
    /** From here on only what is loaded, sent or unsafe counts. */
    hearOnlyDanger() {
      onlyDanger = true;
    },
    hearsOnlyDanger: () => onlyDanger,
  };
})();

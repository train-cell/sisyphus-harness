// The tree of a page while its script works: what a selector finds, what is put in and taken out, and what a person can fill in. `window.js`
// gives it to the script. It is no browser. What it does not know is a fault with a name, so that nobody takes a page for good that was not
// understood.
((parts) => {
  const { words, read, allowed, letters, look, all, textOf, unsafe, strange } = parts;
  const NODE = Symbol("node");
  /** Does what the script has asked for. The page may catch what is thrown, so a refusal is kept as well. */
  const guarded = (act) => {
    try {
      return act();
    } catch (error) {
      throw error?.isRefusal ? parts.keep(error) : error;
    }
  };

  const state = { page: null, focused: null, clock: 0, until: 0, timers: [] };

  // ---------- what a selector finds ----------

  const STEP =
    /^(?:([a-z][a-z0-9-]*|\*)|#([\w-]+)|\.([\w-]+)|\[([\w:-]+)(?:([~^$*|]?=)(?:"([^"]*)"|'([^']*)'|([\w-]+)))?\]|:(checked|disabled|enabled|first-child|last-child|empty)|:not\(([^()]+)\))/i;
  const STATES = {
    checked: (one) => isChecked(one),
    disabled: (one) => one.attributes.has("disabled"),
    enabled: (one) => !one.attributes.has("disabled"),
    "first-child": (one) => elements(one.up)[0] === one,
    "last-child": (one) => elements(one.up).at(-1) === one,
    empty: (one) => one.kids.length === 0,
  };
  const COMPARED = {
    "=": (has, want) => has === want,
    "~=": (has, want) => words(has).has(want),
    "^=": (has, want) => want !== "" && has.startsWith(want),
    "$=": (has, want) => want !== "" && has.endsWith(want),
    "*=": (has, want) => want !== "" && has.includes(want),
    "|=": (has, want) => has === want || has.startsWith(`${want}-`),
  };
  function simple(text) {
    const rules = [];
    let rest = text;
    while (rest !== "") {
      const found = STEP.exec(rest);
      if (found === null)
        throw strange(`the selector ${text.replace(/[^\w .#:-]/g, "").slice(0, 40)}`);
      const [step, tag, id, name, key, how, ...more] = found;
      const [a, b, c, state, not] = more;
      rest = rest.slice(step.length);
      if (tag) rules.push((one) => tag === "*" || one.name === tag.toLowerCase());
      else if (id) rules.push((one) => one.attributes.get("id") === id);
      else if (name) rules.push((one) => words(one.attributes.get("class") ?? "").has(name));
      else if (state) rules.push(STATES[state.toLowerCase()]);
      else if (not) {
        const inner = simple(not.trim());
        rules.push((one) => !inner(one));
      } else {
        const want = a ?? b ?? c;
        const at = key.toLowerCase();
        rules.push(
          (one) =>
            one.attributes.has(at) &&
            (how === undefined || COMPARED[how](one.attributes.get(at), want)),
        );
      }
    }
    return (one) => rules.every((rule) => rule(one));
  }
  function selector(text) {
    const ways = String(text)
      .split(/,(?![^[(]*[\])])/)
      .map((way) => {
        const tokens =
          way
            .trim()
            .replace(/\s*>\s*/g, " > ")
            .match(/(?:\[[^\]]*\]|\([^)]*\)|[^\s[(])+/g) ?? [];
        if (tokens.length === 0) throw strange("an empty selector");
        return tokens.map((one) => (one === ">" ? one : simple(one)));
      });
    const fits = (one, steps, at) => {
      if (!steps[at](one)) return false;
      if (at === 0) return true;
      const isNext = steps[at - 1] === ">";
      const before = isNext ? at - 2 : at - 1;
      for (let up = one.up; up !== null && up.name !== "#page"; up = up.up) {
        if (fits(up, steps, before)) return true;
        if (isNext) return false;
      }
      return false;
    };
    return (one) => ways.some((steps) => fits(one, steps, steps.length - 1));
  }

  // ---------- the tree ----------

  const elements = (node) => (node === null ? [] : node.kids.filter((one) => one.name !== "#text"));
  const holds = (node, one) => {
    for (let at = one; at !== null; at = at.up) if (at === node) return true;
    return false;
  };
  function take(node) {
    if (node.up !== null) node.up.kids.splice(node.up.kids.indexOf(node), 1);
    node.up = null;
  }
  function put(parent, given, before = null) {
    const list = given.map((one) => (one?.[NODE] ? one[NODE] : letters(String(one), null)));
    for (const one of list.flatMap((node) => (node.name === "#part" ? [...node.kids] : [node]))) {
      if (holds(one, parent)) throw new Error("an element cannot stand in itself");
      if (one.name === "script") throw unsafe("a script that the page writes into itself");
      if (one.name !== "#text") allowed(one.name, parent);
      if (one !== before) take(one);
      const at = before === null ? parent.kids.length : parent.kids.indexOf(before);
      if (one !== before) parent.kids.splice(at, 0, one);
      one.up = parent;
    }
  }
  const empty = (node) => {
    for (const one of [...node.kids]) take(one);
  };
  /** A text that the script puts in as HTML. A listener or a program that comes this way was written by nobody. */
  function parsed(node, html) {
    const top = read(String(html), node);
    for (const one of all(top)) {
      if (one.name === "script") throw unsafe("a script that the page writes into itself");
      if ([...one.attributes.keys()].some((key) => key.startsWith("on")))
        throw unsafe("an on… attribute in a text that becomes HTML");
    }
    return top.kids;
  }
  const escaped = (text) =>
    text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\u00a0/g, "&nbsp;");
  const html = (node) => {
    if (node.name === "#text")
      return node.up?.name === "script" || node.up?.name === "style"
        ? node.text
        : escaped(node.text);
    const marks = [...node.attributes].map(
      ([key, value]) => ` ${key}="${value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`,
    );
    const inner = node.kids.map(html).join("");
    return `<${node.name}${marks.join("")}>${parts.isEmpty(node.name) ? "" : `${inner}</${node.name}>`}`;
  };

  function mark(node, name, value) {
    const key = String(name).toLowerCase();
    if (!/^[a-z_][\w:.-]*$/.test(key)) throw new Error("no name of an attribute");
    if (key.startsWith("on"))
      throw unsafe("the script writes an on… attribute: use addEventListener");
    node.attributes.set(key, String(value));
    // A picture loads as soon as it has an address, also outside of the page. `rel` of a link may come after its `href`, so a link is
    // looked at when the script has ended (`hands.js`).
    if (node.name !== "a") look(node);
  }

  // ---------- what a person can change ----------

  const isBox = (node) => /^(?:checkbox|radio)$/.test(node.attributes.get("type") ?? "");
  const isChecked = (node) =>
    node.name === "option"
      ? chosen(node.up)?.includes(node)
      : (node.now.checked ?? node.attributes.has("checked"));
  const options = (node) => all(node).filter((one) => one.name === "option");
  function chosen(node) {
    const select = node.name === "optgroup" ? node.up : node;
    const list = options(select);
    if (select.now.at !== undefined) return list.filter((_, at) => at === select.now.at);
    const said = list.filter((one) => one.attributes.has("selected"));
    return said.length > 0 ? said.slice(-1) : list.slice(0, 1);
  }
  const optionValue = (one) => one.attributes.get("value") ?? textOf(one).trim();
  function valueIn(node) {
    if (node.name === "select") return chosen(node).map(optionValue)[0] ?? "";
    if (node.name === "option") return optionValue(node);
    if (node.name === "textarea") return node.now.value ?? textOf(node).replace(/^\n/, "");
    return node.now.value ?? node.attributes.get("value") ?? (isBox(node) ? "on" : "");
  }
  /** What the script writes into a field can be seen, so it belongs to the document. What a hand has filled in does not count as a reaction. */
  function setValue(node, value) {
    node.now.shown = String(value);
    if (node.name === "select")
      node.now.at = options(node).findIndex((one) => optionValue(one) === String(value));
    else if (node.name === "option" || node.name === "button") mark(node, "value", value);
    else node.now.value = String(value);
  }
  function check(node, isOn) {
    node.now.checked = Boolean(isOn);
    node.now.isMarked = node.now.checked;
    if (isOn && node.attributes.get("type") === "radio") freeOthers(node);
  }
  function freeOthers(node) {
    for (const one of all(state.page))
      if (
        one !== node &&
        one.attributes.get("type") === "radio" &&
        one.attributes.get("name") === node.attributes.get("name")
      )
        one.now.checked = false;
  }
  const formOf = (node) => {
    const id = node.attributes.get("form");
    if (id !== undefined)
      return all(state.page).find((one) => one.attributes.get("id") === id) ?? null;
    for (let at = node.up; at !== null; at = at.up) if (at.name === "form") return at;
    return null;
  };
  const FIELDS = words("input select textarea button output fieldset");
  const fieldsOf = (form) =>
    all(state.page).filter((one) => FIELDS.has(one.name) && formOf(one) === form);
  function reset(form) {
    for (const one of fieldsOf(form))
      Object.assign(one.now, {
        value: undefined,
        checked: undefined,
        at: undefined,
        shown: undefined,
        isMarked: undefined,
      });
  }

  Object.assign(parts, {
    NODE,
    state,
    guarded,
    selector,
    elements,
    holds,
    take,
    put,
    empty,
    parsed,
    html,
    mark,
  });
  Object.assign(parts, {
    isBox,
    isChecked,
    options,
    chosen,
    optionValue,
    valueIn,
    setValue,
    check,
    freeOthers,
    formOf,
    fieldsOf,
    reset,
  });
})(globalThis.parts);

// The small parts of an element that a script asks for as things of their own: its style, its classes, its data and the fields of a form.
((parts) => {
  const { words, guarded, mark, element, letters, list, known, strange } = parts;

  const kebab = (name) => name.replace(/[A-Z]/g, (one) => `-${one.toLowerCase()}`);
  function styleOf(node) {
    const now = () => {
      const pairs = (node.attributes.get("style") ?? "").split(/;(?![^(]*\))/);
      return new Map(
        pairs
          .map((one) => [one.split(":")[0].trim(), one.slice(one.indexOf(":") + 1).trim()])
          .filter(([name]) => name !== ""),
      );
    };
    const write = (name, value) => {
      const rules = now();
      if (value === "" || value === null) rules.delete(name);
      else rules.set(name, String(value));
      mark(node, "style", [...rules].map((one) => one.join(": ")).join("; "));
      return true;
    };
    const acts = {
      setProperty: (name, value) => void write(name, value),
      removeProperty: (name) => void write(name, ""),
      getPropertyValue: (name) => now().get(name) ?? "",
    };
    return new Proxy(acts, {
      get(_, name) {
        if (typeof name === "symbol") return undefined;
        if (Object.hasOwn(acts, name)) return (...given) => guarded(() => acts[name](...given));
        return name === "cssText"
          ? (node.attributes.get("style") ?? "")
          : (now().get(kebab(name)) ?? "");
      },
      set: (_, name, value) =>
        guarded(() => {
          if (name !== "cssText") return write(kebab(name), value);
          mark(node, "style", value);
          return true;
        }),
    });
  }

  function classesOf(node) {
    const now = () =>
      [...words((node.attributes.get("class") ?? "").trim().replace(/\s+/g, " "))].filter(Boolean);
    const write = (names) => mark(node, "class", [...new Set(names)].join(" "));
    const has = (name) => now().includes(String(name));
    const acts = {
      add: (...names) => write([...now(), ...names]),
      remove: (...names) => write(now().filter((one) => !names.includes(one))),
      contains: has,
      toggle(name, isOn = !has(name)) {
        if (isOn) acts.add(name);
        else acts.remove(name);
        return Boolean(isOn);
      },
      replace(from, to) {
        if (!has(from)) return false;
        write(now().map((one) => (one === from ? to : one)));
        return true;
      },
      length: now().length,
      [Symbol.iterator]: () => now()[Symbol.iterator](),
    };
    return known(acts, "classList");
  }

  const dataOf = (node) =>
    new Proxy(Object.create(null), {
      get: (_, name) =>
        typeof name === "string" ? node.attributes.get(`data-${kebab(name)}`) : undefined,
      set(_, name, value) {
        mark(node, `data-${kebab(name)}`, value);
        return true;
      },
      has: (_, name) => typeof name === "string" && node.attributes.has(`data-${kebab(name)}`),
      deleteProperty: (_, name) => node.attributes.delete(`data-${kebab(name)}`) || true,
    });

  function fieldsIn(form) {
    const fields = parts.fieldsOf(form);
    const isNamed = (one, name) =>
      one.attributes.get("name") === name || one.attributes.get("id") === name;
    /** Several circles with one name are a list, and its value is the one of the chosen circle. */
    const choice = (found) =>
      new Proxy(list(found, true), {
        get: (one, name) =>
          name === "value"
            ? (found.filter(parts.isChecked).map(parts.valueIn)[0] ?? "")
            : one[name],
        set() {
          throw strange("a list of fields that is written");
        },
      });
    return new Proxy(list(fields, false), {
      get: (one, name) => {
        const found = fields.filter((field) => typeof name === "string" && isNamed(field, name));
        if (found.length > 1) return choice(found);
        return found.length === 1 ? parts.wrap(found[0]) : one[name];
      },
    });
  }

  function copied(node, isDeep) {
    if (node.name === "#text") return letters(node.text, null);
    const made = element(node.name, null);
    for (const [key, value] of node.attributes) made.attributes.set(key, value);
    if (isDeep)
      for (const kid of node.kids) made.kids.push(Object.assign(copied(kid, true), { up: made }));
    return made;
  }

  Object.assign(parts, { styleOf, classesOf, dataOf, fieldsIn, copied });
})(globalThis.parts);

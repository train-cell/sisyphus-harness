// The signs of HTML, and the texts of other people: in which ways a page can have one of them, and whether a tag comes from it.
((parts) => {
  const { refuse } = parts;
  const words = (text) => new Set(text.split(" "));
  const SIGNS = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
    copy: "©",
    reg: "®",
    trade: "™",
    euro: "€",
    hellip: "…",
    mdash: "—",
    ndash: "–",
    laquo: "«",
    raquo: "»",
    ldquo: "“",
    rdquo: "”",
    lsquo: "‘",
    rsquo: "’",
    middot: "·",
    bull: "•",
    times: "×",
    divide: "÷",
    minus: "−",
    plusmn: "±",
    deg: "°",
    rarr: "→",
    larr: "←",
    uarr: "↑",
    darr: "↓",
    check: "✓",
    frac12: "½",
    le: "≤",
    ge: "≥",
    ne: "≠",
  };

  /** The text behind the signs. One that is not known, or has no end, could be read in two ways. */
  function decoded(text) {
    return text.replace(
      /&(?:#(x[0-9a-f]+|[0-9]+)(;?)|([a-z][a-z0-9]*)(;?))/gi,
      (_, number, end, name, close) => {
        if (name !== undefined) {
          if (close && Object.hasOwn(SIGNS, name)) return SIGNS[name];
          throw refuse(
            "ERR_PAGE_BROKEN",
            "a sign that begins with & and is not known here: write the letter itself, and &amp; for an &",
          );
        }
        const code = /^x/i.test(number) ? Number.parseInt(number.slice(1), 16) : Number(number);
        const isLetter =
          code >= 32 ? code < 0x7f || (code > 0x9f && code <= 0x10ffff) : code === 9 || code === 10;
        if (!end || !isLetter || (code >= 0xd800 && code <= 0xdfff))
          throw refuse("ERR_PAGE_BROKEN", "a number after &# that is no letter");
        return String.fromCodePoint(code);
      },
    );
  }

  const flat = (text) => text.toLowerCase().replace(/\s+/g, "");
  const orSame = (one, act) => {
    try {
      return act(one);
    } catch {
      // intentionally ignored: what cannot be read once more stays as it is
      return one;
    }
  };
  /** A text of somebody else as it came, and as a page has it that reads its signs once more. */
  const waysOf = (text) =>
    [
      text,
      text.replace(/(?:%[0-9a-f]{2})+/gi, (one) => orSame(one, decodeURIComponent)),
      text.replace(/&#?[a-z0-9]+;/gi, (one) => orSame(one, decoded)),
      text.replace(/\\(?:x([0-9a-f]{2})|u([0-9a-f]{4}))/gi, (_, a, b) =>
        String.fromCharCode(Number.parseInt(a ?? b, 16)),
      ),
    ].filter((one) => one === text || one.length >= 10);
  /** The texts that could become markup. A single word such as `form` or `main` cannot, and it stands in every page. */
  let foreigners = [];
  const meet = (texts) => {
    const all = new Set(texts.flatMap(waysOf).filter((one) => /[\s<>"'`=/&]/.test(one)));
    foreigners = [...all].map((text) => ({ low: text.toLowerCase(), flat: flat(text) }));
  };
  /** Where each of them stands in this text. */
  function placesOf(html) {
    const places = [];
    const low = html.toLowerCase();
    for (const { low: one } of foreigners)
      for (let at = low.indexOf(one); at !== -1; at = low.indexOf(one, at + one.length))
        places.push({ from: at, to: at + one.length, text: one });
    return places;
  }
  /** Whether a stranger has written this tag, or a part of it that is not the inside of a value. */
  function isForeign(html, places, from, to, node) {
    const values = [...node.attributes.values()].map((one) => one.toLowerCase());
    const isValue = ({ text }) => values.some((one) => one.includes(text));
    const isPart = (one) => one.from > from && one.to < to && isValue(one);
    if (places.some((one) => one.from < to && one.to > from && !isPart(one))) return true;
    // The script of the page may have cut the text. A tag with something of its own is enough to know it again. One like `<p>` or
    // `<div class="card">` stands in many texts, so there the first letters behind it have to be the same as well.
    const tag = html.slice(from, to);
    const isPlain = [...node.attributes.keys()].every((key) =>
      /^(?:class|id|lang|title)$/.test(key),
    );
    const behind = /^(?:<[^>]*>)*[^<]{0,12}/.exec(flat(html.slice(to, to + 200)))?.[0] ?? "";
    const piece = flat(tag) + (isPlain ? behind : "");
    const isKnown = !isPlain || /[^<>]{3}$/.test(behind);
    if (isKnown && foreigners.some((one) => one.flat.includes(piece))) return true;
    // Or a quote of the stranger has ended a value of the page, and the next attribute is one of the stranger.
    return [...tag.matchAll(/["']\s+[^\s"'<>/=]+\s*=\s*["']?[^"'>]{0,3}/g)].some((found) => {
      const next = flat(found[0]);
      const before = flat(tag.slice(0, found.index)).slice(-6);
      return foreigners.some(
        (one) => one.flat.startsWith(next) || one.flat.includes(before + next),
      );
    });
  }

  Object.assign(parts, { words, decoded, meet, placesOf, isForeign });
})(globalThis.parts);

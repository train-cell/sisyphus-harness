/**
 * Strict reader of JSON text (ADR 0001). It refuses what JSON.parse accepts silently: duplicate keys,
 * NaN and Infinity, numbers that overflow a double, lone surrogates, nesting deeper than 64 levels,
 * and text above the size limit. The first error in the text wins.
 *
 * Keys are written with defineProperty, so a key named "__proto__" stays an ordinary own key.
 */
import { ContractError } from "./errors.ts";

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export const MAX_DEPTH = 64;

/** The size limit when the caller names none: 4 MiB, the largest line of the kernel protocol. */
export const DEFAULT_MAX_BYTES = 4 << 20;

/** The longest number literal. A double needs far fewer, and the languages differ about huge ones. */
export const MAX_NUMBER_LENGTH = 1000;

const WHITESPACE = " \t\n\r";
/** A number, also one that is cut after its point or its exponent. CUT finds those. */
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]*)?(?:[eE][+-]?[0-9]*)?/y;
const CUT = /\.(?![0-9])|[eE][+-]?$/;
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/** Reads one JSON value. Errors carry a code from ADR 0001 and an empty path. */
export function parseStrict(text: string, maxBytes: number = DEFAULT_MAX_BYTES): JsonValue {
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new ContractError("ERR_JSON_SIZE", "", `text is larger than ${maxBytes} bytes`);
  }
  const reader = new Reader(text);
  const value = reader.value(0);
  reader.skipWhitespace();
  if (reader.index !== text.length) {
    throw syntax("text continues after the value");
  }
  return value;
}

function syntax(message: string): ContractError {
  return new ContractError("ERR_JSON_SYNTAX", "", message);
}

function setOwn(target: Record<string, JsonValue>, key: string, value: JsonValue): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function isHigh(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff;
}

function isLow(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

class Reader {
  readonly text: string;
  index = 0;

  constructor(text: string) {
    this.text = text;
  }

  skipWhitespace(): void {
    while (this.index < this.text.length && WHITESPACE.includes(this.text.charAt(this.index))) {
      this.index += 1;
    }
  }

  value(enclosing: number): JsonValue {
    this.skipWhitespace();
    const char = this.text.charAt(this.index);
    if (char === "{") return this.object(enclosing + 1);
    if (char === "[") return this.array(enclosing + 1);
    if (char === '"') return this.string();
    if (char === "t") return this.word("true", true);
    if (char === "f") return this.word("false", false);
    if (char === "n") return this.word("null", null);
    if (char === "-" || (char >= "0" && char <= "9" && char !== "")) return this.number();
    if (this.text.startsWith("NaN", this.index) || this.text.startsWith("Infinity", this.index)) {
      throw new ContractError("ERR_JSON_NUMBER", "", "NaN and Infinity are not JSON numbers");
    }
    throw syntax("a value is expected here");
  }

  word<T extends JsonValue>(literal: string, value: T): T {
    if (!this.text.startsWith(literal, this.index)) {
      throw syntax("a literal is misspelled");
    }
    this.index += literal.length;
    return value;
  }

  object(depth: number): JsonValue {
    if (depth > MAX_DEPTH) throw depthError();
    this.index += 1;
    const result: Record<string, JsonValue> = {};
    this.skipWhitespace();
    if (this.text.charAt(this.index) === "}") {
      this.index += 1;
      return result;
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text.charAt(this.index) !== '"') {
        throw syntax("an object key is expected here");
      }
      const key = this.string();
      if (Object.hasOwn(result, key)) {
        throw new ContractError("ERR_JSON_DUPLICATE_KEY", "", "the same key appears twice");
      }
      this.skipWhitespace();
      if (this.text.charAt(this.index) !== ":") {
        throw syntax("a colon is expected after a key");
      }
      this.index += 1;
      setOwn(result, key, this.value(depth));
      this.skipWhitespace();
      const next = this.text.charAt(this.index);
      if (next === "}") {
        this.index += 1;
        return result;
      }
      if (next !== ",") throw syntax("a comma or a closing brace is expected");
      this.index += 1;
    }
  }

  array(depth: number): JsonValue {
    if (depth > MAX_DEPTH) throw depthError();
    this.index += 1;
    const items: JsonValue[] = [];
    this.skipWhitespace();
    if (this.text.charAt(this.index) === "]") {
      this.index += 1;
      return items;
    }
    for (;;) {
      items.push(this.value(depth));
      this.skipWhitespace();
      const next = this.text.charAt(this.index);
      if (next === "]") {
        this.index += 1;
        return items;
      }
      if (next !== ",") throw syntax("a comma or a closing bracket is expected");
      this.index += 1;
    }
  }

  string(): string {
    this.index += 1;
    let out = "";
    for (;;) {
      if (this.index >= this.text.length) throw syntax("the string is not closed");
      const unit = this.text.charCodeAt(this.index);
      if (unit === 0x22) {
        this.index += 1;
        return out;
      }
      if (unit === 0x5c) {
        out += this.escape();
      } else if (unit < 0x20) {
        throw syntax("a control character must be escaped");
      } else if (isHigh(unit)) {
        const low = this.text.charCodeAt(this.index + 1);
        if (!isLow(low)) throw unicodeError("a lone surrogate");
        out += this.text.slice(this.index, this.index + 2);
        this.index += 2;
      } else if (isLow(unit)) {
        throw unicodeError("a lone surrogate");
      } else {
        out += this.text.charAt(this.index);
        this.index += 1;
      }
    }
  }

  escape(): string {
    const code = this.text.charAt(this.index + 1);
    if (code === "u") return this.unicodeEscape();
    const simple = Object.hasOwn(SIMPLE_ESCAPES, code) ? SIMPLE_ESCAPES[code] : undefined;
    if (simple === undefined) throw syntax("an unknown escape");
    this.index += 2;
    return simple;
  }

  unicodeEscape(): string {
    const unit = this.hex4(this.index + 2);
    this.index += 6;
    if (isLow(unit)) throw unicodeError("a lone low surrogate");
    if (!isHigh(unit)) return String.fromCharCode(unit);
    if (this.text.slice(this.index, this.index + 2) !== "\\u") {
      throw unicodeError("a high surrogate needs a low one");
    }
    const low = this.hex4(this.index + 2);
    if (!isLow(low)) throw unicodeError("a high surrogate needs a low one");
    this.index += 6;
    return String.fromCharCode(unit, low);
  }

  hex4(start: number): number {
    const digits = this.text.slice(start, start + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(digits)) {
      throw syntax("a \\u escape needs four hex digits");
    }
    return Number.parseInt(digits, 16);
  }

  number(): number {
    if (this.text.startsWith("-Infinity", this.index)) {
      throw new ContractError("ERR_JSON_NUMBER", "", "-Infinity is not a JSON number");
    }
    NUMBER.lastIndex = this.index;
    const match = NUMBER.exec(this.text);
    if (match === null || CUT.test(match[0])) throw syntax("a digit is expected");
    if (match[0].length > MAX_NUMBER_LENGTH) {
      throw new ContractError("ERR_JSON_NUMBER", "", "the number has too many characters");
    }
    this.index += match[0].length;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) {
      throw new ContractError("ERR_JSON_NUMBER", "", "the number is larger than a double");
    }
    return value;
  }
}

function depthError(): ContractError {
  return new ContractError("ERR_JSON_DEPTH", "", `nested deeper than ${MAX_DEPTH} levels`);
}

function unicodeError(message: string): ContractError {
  return new ContractError("ERR_JSON_UNICODE", "", message);
}

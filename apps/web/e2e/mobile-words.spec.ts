/**
 * The words of the phone's page stand in one table with an English and a Greek column (plan H13), and what others wrote never becomes a part
 * of the page. This reads the source of the page itself, so a word that no test opens is found too. It needs no browser.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { parseSync } from "vite";
import { el, en } from "../src/mobile/words.ts";

const FOLDER = fileURLToPath(new URL("../src/mobile/", import.meta.url));
/** What a person or a screen reader hears of an attribute. */
const SAID = new Set(["aria-label", "aria-description", "title", "alt", "placeholder", "label"]);
const sources = readdirSync(FOLDER)
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => ({ name, text: readFileSync(`${FOLDER}${name}`, "utf8") }));

interface Node {
  readonly type: string;
  readonly [key: string]: unknown;
}
const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";
const isWord = (text: unknown): text is string =>
  typeof text === "string" && /\p{L}{2,}/u.test(text);

/** The words that an expression can put on the screen: its own text, and the text of each of its branches. */
function textIn(node: unknown): string[] {
  if (!isNode(node)) return [];
  switch (node.type) {
    case "Literal":
      return isWord(node.value) ? [node.value] : [];
    case "TemplateLiteral":
      return [
        ...(node.quasis as { value: { cooked: string } }[])
          .map((one) => one.value.cooked)
          .filter(isWord),
        ...(node.expressions as unknown[]).flatMap(textIn),
      ];
    case "ConditionalExpression":
      return [...textIn(node.consequent), ...textIn(node.alternate)];
    case "LogicalExpression":
    case "BinaryExpression":
      return node.operator === "===" || node.operator === "!=="
        ? []
        : [...textIn(node.left), ...textIn(node.right)];
    case "JSXExpressionContainer":
      return textIn(node.expression);
    case "JSXText":
      return isWord(node.value) ? [node.value.trim()] : [];
    default:
      return [];
  }
}

/** Every word that stands on the screen or in the ear without coming from the table. */
function typedIn(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(typedIn);
  if (!isNode(node)) return [];
  const own =
    node.type === "JSXElement" || node.type === "JSXFragment"
      ? (node.children as unknown[]).flatMap(textIn)
      : node.type === "JSXAttribute" && SAID.has(String((node.name as Node).name))
        ? textIn(node.value)
        : [];
  return [
    ...own,
    ...Object.entries(node)
      .filter(([key]) => key !== "parent")
      .flatMap(([, value]) => typedIn(value)),
  ];
}
const found = (name: string, text: string): string[] => {
  const { program, errors } = parseSync(name, text);
  expect(errors, name).toEqual([]);
  return typedIn(program);
};

test("no screen of the phone has a word typed into it", () => {
  // The reader sees such a word, wherever it stands.
  const probe = `export const A = () => <p title="Say it">{x ? "Yes" : \`No \${y}\`} Hello <b>{z && "there"}</b></p>;`;
  expect(found("probe.tsx", probe).sort()).toEqual(["Hello", "No ", "Say it", "Yes", "there"]);
  expect(sources.length).toBeGreaterThan(20);
  for (const { name, text } of sources)
    if (name.endsWith(".tsx")) expect(found(name, text), name).toEqual([]);
});

test("each word has its Greek, and the Greek is Greek", () => {
  const leaves = (value: unknown, path = ""): [string, string][] => {
    if (typeof value === "string") return [[path, value]];
    // A sentence with a number in it is tried with two of them, because one and many are said differently.
    if (typeof value === "function")
      return [1, 7].map((n) => [`${path}(${n})`, String(value(n, n + 1))]);
    if (typeof value === "object" && value !== null)
      return Object.entries(value).flatMap(([key, one]) => leaves(one, `${path}.${key}`));
    return [];
  };
  const [english, greek] = [new Map(leaves(en)), new Map(leaves(el))];
  expect([...greek.keys()]).toEqual([...english.keys()]);
  // The name of the other language is said in that language, and money and time are written alike.
  const alike = [...greek].filter(
    ([key, value]) =>
      !/\p{Script=Greek}/u.test(value) && !/^\.(?:language|money|voiceTime)/.test(key),
  );
  expect(alike).toEqual([]);
  expect(
    [...english].filter(([key, value]) => /\p{Script=Greek}/u.test(value) && key !== ".language"),
  ).toEqual([]);
});

test("nothing that others wrote is ever read as a part of the page, and the page has no script in its text", () => {
  for (const { name, text } of sources)
    expect(text, name).not.toMatch(
      /dangerouslySetInnerHTML|\.innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/,
    );
  const page = readFileSync(`${FOLDER}index.html`, "utf8");
  const scripts = page.match(/<script[^>]*>[^<]*/g) ?? [];
  expect(scripts).toEqual(['<script type="module" src="./main.tsx">']);
  expect(page).not.toMatch(/\son\w+=|<style|style=/);
});

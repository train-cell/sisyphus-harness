//! The worst answer is `is_complete` although a caller is missing. Each case here has a caller. The graph finds it, or says that it does
//! not know everything.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::{Case, open};

const PARSE: (&str, &str) = ("a.ts", "export function parse() {}\n");

const TYPESCRIPT: [Case; 31] = [
    // The title of a group or a test is no name of the code.
    (
        "parse",
        "a.test.ts",
        &[
            PARSE,
            (
                "a.test.ts",
                "import { parse } from \"./a\";\ndescribe(\"parse\", () => { it(\"works\", () => { parse(); }); });\n",
            ),
        ],
    ),
    (
        "parse",
        "a.test.ts",
        &[
            PARSE,
            (
                "a.test.ts",
                "import { parse } from \"./a\";\nit(\"parse\", () => { parse(); });\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "export default function run() {}\n"),
            (
                "b.ts",
                "import go from \"./a\";\nexport const x = () => go();\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "function run() {}\nexport default run;\n"),
            (
                "b.ts",
                "import go from \"./a\";\nexport const x = () => go();\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "function run() {}\nexport { run as go };\n"),
            (
                "b.ts",
                "import { go } from \"./a\";\nexport const x = () => go();\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "function run() {}\nexport { run as default };\n"),
            (
                "b.ts",
                "import go from \"./a\";\nexport const x = () => go();\n",
            ),
        ],
    ),
    (
        "run",
        "b.js",
        &[
            ("a.js", "function run() {}\nmodule.exports = { run };\n"),
            (
                "b.js",
                "const { run } = require(\"./a\");\nfunction x() { run(); }\n",
            ),
        ],
    ),
    (
        "run",
        "b.js",
        &[
            ("a.js", "exports.run = function run() {};\n"),
            (
                "b.js",
                "const a = require(\"./a\");\nfunction x() { a.run(); }\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "export function run() {}\n"),
            (
                "b.ts",
                "export async function x() { const { run } = await import(\"./a\"); run(); }\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "export function run() {}\n"),
            (
                "b.ts",
                "export async function x() { const m = await import(\"./a\"); m.run(); }\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "export function run() {}\n"),
            (
                "b.ts",
                "export const x = () => import(\"./a\").then((m) => m.run());\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("src/a.ts", "export function run() {}\n"),
            (
                "b.ts",
                "import { run } from \"@/a\";\nexport const x = () => run();\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("src/a.ts", "export function run() {}\n"),
            (
                "b.ts",
                "import * as a from \"~/a\";\nexport const x = () => a.run();\n",
            ),
        ],
    ),
    (
        "total",
        "c.ts",
        &[
            ("a.ts", "export const total = () => 1;\n"),
            (
                "b.ts",
                "import { total } from \"./a\";\nexport const shop = { prices: { total } };\n",
            ),
            (
                "c.ts",
                "import { shop } from \"./b\";\nexport const x = () => shop.prices.total();\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "export function run() {}\n"),
            (
                "b.ts",
                "export const x = (deps: { run(): void }) => deps.run();\n",
            ),
        ],
    ),
    (
        "Box",
        "b.ts",
        &[
            ("a.ts", "export interface Box<T> { t: T }\n"),
            (
                "b.ts",
                "import type { Box } from \"./a\";\nexport const x = (b: Box<string>) => b;\n",
            ),
        ],
    ),
    (
        "Box",
        "b.ts",
        &[
            ("a.ts", "export interface Box { t: 1 }\n"),
            (
                "b.ts",
                "import type * as a from \"./a\";\nexport const x = (b: a.Box) => b;\n",
            ),
        ],
    ),
    (
        "Box",
        "b.ts",
        &[
            ("a.ts", "export class Box { }\n"),
            (
                "b.ts",
                "import { Box } from \"./a\";\nexport class Small extends Box {}\n",
            ),
        ],
    ),
    (
        "Box",
        "b.ts",
        &[
            ("a.ts", "export class Box { }\n"),
            (
                "b.ts",
                "import * as a from \"./a\";\nexport class Small extends a.Box {}\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "export function run() {}\n"),
            (
                "b.ts",
                "import { run } from \"./a\";\nexport const x = (go = run) => go();\n",
            ),
        ],
    ),
    (
        "run",
        "b.ts",
        &[
            ("a.ts", "export function run() {}\n"),
            (
                "b.ts",
                "import { run as go } from \"./a\";\nexport const x = { go };\n",
            ),
        ],
    ),
    (
        "run",
        "b.vue",
        &[
            ("a.ts", "export function run() {}\n"),
            (
                "b.vue",
                "<script>import { run } from \"./a\"; run();</script>\n",
            ),
        ],
    ),
    (
        "run",
        "i.ts",
        &[
            ("a.ts", "export function run() {}\n"),
            ("b.ts", "export * from \"./a\";\n"),
            ("c.ts", "export * from \"./b\";\n"),
            ("d.ts", "export * from \"./c\";\n"),
            ("e.ts", "export * from \"./d\";\n"),
            ("f.ts", "export * from \"./e\";\n"),
            ("g.ts", "export * from \"./f\";\n"),
            ("h.ts", "export * from \"./g\";\n"),
            (
                "i.ts",
                "import { run } from \"./h\";\nexport const x = () => run();\n",
            ),
        ],
    ),
    (
        "Color",
        "b.ts",
        &[
            ("a.ts", "export enum Color { Red }\n"),
            (
                "b.ts",
                "import { Color } from \"./a\";\nexport const x = (c: typeof Color.Red) => c;\n",
            ),
        ],
    ),
    // A name of the system that means something else here.
    (
        "open",
        "b.ts",
        &[
            ("a.ts", "export class Vault { open() {} }\n"),
            (
                "b.ts",
                "import path from \"path\";\nexport const x = (path: { open(): void }) => path.open();\n",
            ),
        ],
    ),
    (
        "open",
        "b.ts",
        &[
            ("a.ts", "export class Vault { open() {} }\n"),
            (
                "b.ts",
                "export function x(all) { for (const process of all) process.open(); }\n",
            ),
        ],
    ),
    (
        "open",
        "b.ts",
        &[
            ("a.ts", "export class Vault { open() {} }\n"),
            (
                "b.ts",
                "export function x({ document }) { document.open(); }\n",
            ),
        ],
    ),
    // A value with the name of the module or of the class from which it comes.
    (
        "Job.run",
        "b.ts",
        &[
            (
                "jobs.ts",
                "export class Job { run() {} }\nexport function run() {}\n",
            ),
            (
                "b.ts",
                "import * as jobs from \"./jobs\";\nexport const x = (jobs: { run(): void }) => jobs.run();\n",
            ),
        ],
    ),
    (
        "Vault.open",
        "b.ts",
        &[
            (
                "a.ts",
                "export class Door { static open() {} }\nexport class Vault { open() {} }\n",
            ),
            (
                "b.ts",
                "import { Door } from \"./a\";\nexport function x(all) { for (const Door of all) Door.open(); }\n",
            ),
        ],
    ),
    // `set` is a value of Python.
    (
        "add",
        "b.ts",
        &[
            ("a.ts", "export class Vault { add() {} }\n"),
            ("b.ts", "export const x = () => set.add();\n"),
        ],
    ),
    // The type of the call has the method from above, and another type with its name has one of its own.
    (
        "Base.open",
        "b.ts",
        &[
            ("a.ts", "export class Vault { open() {} }\n"),
            ("base.ts", "export class Base { open() {} }\n"),
            (
                "b.ts",
                "import { Base } from \"./base\";\nclass Vault extends Base { x() { this.open(); } }\n",
            ),
        ],
    ),
];

#[test]
fn a_caller_in_typescript_is_found_or_the_answer_is_open() {
    // Only the file of a kind that nobody reads here.
    assert_eq!(open(&TYPESCRIPT), [21]);
}

//! Callers and tests in TypeScript projects with several packages.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::Kind;

fn studio() -> Project {
    Project::of(&[
        (
            "packages/core/package.json",
            r#"{"name": "@studio/core", "exports": {".": {"types": "./src/index.ts"}, "./time": "./src/time.ts"}}"#,
        ),
        (
            "packages/core/src/index.ts",
            "export { parse as ανάλυση, type Options } from \"./parse.js\";\nexport * from \"./time.ts\";\nexport * as draw from \"./draw\";\n",
        ),
        (
            "packages/core/src/parse.ts",
            "export interface Options { deep: boolean }\nexport const parse = (text: string, options?: Options): string => clean(text);\nfunction clean(text: string) { return text.trim(); }\nexport default function run(): void { parse(\"\"); }\n",
        ),
        (
            "packages/core/src/time.ts",
            "export class Clock {\n  now(): number { return this.#read(); }\n  #read() { return 1; }\n  later = () => this.now() + 1;\n}\nexport const start = 1;\n",
        ),
        (
            "packages/core/src/draw/index.tsx",
            "import { start } from \"../time.ts\";\nexport const Page = () => <Row at={start} />;\nfunction Row({ at }: { at: number }) { return <b>{at}</b>; }\n",
        ),
        (
            "packages/app/package.json",
            r#"{"name": "@studio/app", "main": "src/main.ts"}"#,
        ),
        (
            "packages/app/src/main.ts",
            "import { ανάλυση, draw, Clock } from \"@studio/core\";\nimport * as time from \"@studio/core/time\";\nimport run from \"../../core/src/parse\";\n\nexport function main() {\n  ανάλυση(\"x\");\n  draw.Page();\n  const clock = new Clock();\n  clock.now();\n  return time.start;\n}\nrun();\n",
        ),
        (
            "packages/app/test/main.test.ts",
            "import { main } from \"../src/main.ts\";\nimport { describe, it } from \"vitest\";\n\ndescribe(\"η εφαρμογή\", () => {\n  it(\"starts\", () => { main(); });\n  it.each([1])(\"counts %i\", () => { helper(); });\n});\nfunction helper() { main(); }\n",
        ),
    ])
}

#[test]
fn callers_are_found_across_packages_and_through_files_that_pass_names_on() {
    let studio = studio();
    let main = "packages/app/src/main.ts main".to_owned();
    assert_eq!(
        studio.callers("parse"),
        [main.clone(), "packages/core/src/parse.ts run".into()]
    );
    assert_eq!(
        studio.callers("clean"),
        ["packages/core/src/parse.ts parse"]
    );
    assert_eq!(
        studio.callers("start"),
        [main.clone(), "packages/core/src/draw/index.tsx Page".into()]
    );
    assert_eq!(studio.callers("Page"), [main.as_str()]);
    assert_eq!(
        studio.callers("Row"),
        ["packages/core/src/draw/index.tsx Page"]
    );
    assert_eq!(
        studio.callers("Options"),
        ["packages/core/src/parse.ts parse"]
    );
    assert_eq!(studio.callers("Clock"), [main]);
}

#[test]
fn methods_and_fields_with_functions_belong_to_their_class() {
    let studio = studio();
    assert_eq!(
        studio.callers("Clock.now"),
        [
            "packages/app/src/main.ts main?",
            "packages/core/src/time.ts Clock.later"
        ]
    );
    assert_eq!(
        studio.callers("#read"),
        ["packages/core/src/time.ts Clock.now"]
    );
}

#[test]
fn a_test_has_the_names_of_its_groups() {
    let studio = studio();
    let file = "packages/app/test/main.test.ts";
    assert_eq!(
        studio.tests("main", 2),
        [
            format!("{file} helper"),
            format!("{file} η εφαρμογή.counts %i"),
            format!("{file} η εφαρμογή.starts"),
        ]
    );
    let impact = studio.impact("main", 1);
    assert_eq!(
        impact
            .tests
            .iter()
            .filter(|hit| hit.kind == Some(Kind::Test))
            .count(),
        1
    );
}

#[test]
fn a_call_that_is_made_at_run_time_leaves_the_answer_open() {
    let project = Project::of(&[
        (
            "a.ts",
            "export function one() {}\nexport const all = { one };\n",
        ),
        (
            "b.ts",
            "import { all } from \"./a\";\nexport const go = (name: \"one\") => all[name]();\n",
        ),
        (
            "c.js",
            "async function load(name) { return import(name); }\n",
        ),
    ]);
    let impact = project.impact("one", 1);
    assert_eq!((impact.is_complete, impact.gap_count), (false, 2));
    // `{ one }` uses it.
    assert_eq!(common::short(&impact.callers), ["a.ts all"]);
    let quiet = Project::of(&[
        ("a.ts", "export function one() {}\n"),
        ("b.py", "eval('x')\n"),
    ]);
    assert!(quiet.impact("one", 1).is_complete);
}

#[test]
fn never_blind_for_a_package_that_is_there_twice() {
    let texts = ["now", "old"].map(|name| {
        [
            ("package.json", "{\"name\": \"@bank/shop\"}"),
            ("src/index.ts", "export function fee() {}\n"),
            (
                "cart.ts",
                "import { fee } from \"@bank/shop\";\nexport function total() { return fee(); }\n",
            ),
        ]
        .map(|(path, text)| (format!("{name}/{path}"), text))
    });
    let mut files: Vec<(&str, &str)> = texts
        .iter()
        .flatten()
        .map(|(path, text)| (path.as_str(), *text))
        .collect();
    // One that stands in neither of them can mean both, also in the folder of one.
    let main = "import { fee } from \"@bank/shop\";\nfee();\n";
    files.extend([
        (
            "tool/package.json",
            "{\"dependencies\": {\"@bank/shop\": \"workspace:*\"}}",
        ),
        ("tool/main.ts", main),
        ("now/tool/package.json", "{}"),
        ("now/tool/main.ts", main),
    ]);
    let project = Project::of(&files);
    for name in ["now", "old"] {
        let found = common::short(&project.impact(&format!("{name}/src/index.ts"), 1).callers);
        let own = format!("{name}/cart.ts total");
        let mut wanted = [own.as_str(), "now/tool/main.ts ?", "tool/main.ts ?"];
        wanted.sort_unstable();
        assert_eq!(found, wanted);
    }
}

#[test]
fn the_name_of_a_class_is_no_value_that_hides_it() {
    let text = "class Door { static open() {} }\nclass Vault { static open() {} }\nfunction use() { Door.open(); }\n";
    let project = Project::of(&[("a.ts", text)]);
    assert_eq!(project.callers("Door.open"), ["a.ts use"]);
    assert_eq!(project.callers("Vault.open"), [""; 0]);
}

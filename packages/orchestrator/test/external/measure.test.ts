/** The files by which the work of an external worker is measured (plan §8.6). What it means that one of them was changed: `packages/cli/test/external-run.test.ts`. */
import { describe, expect, it } from "vitest";
import { measuresIn } from "../../src/external/measure.ts";

describe("the files by which work is measured", () => {
  it.each([
    ...["tests/x.py", "src/x_test.go", "src/__tests__/x.js", "a/b.spec.tsx", "test_x.py"],
    ...["Tests/AppTests/Helpers.swift", "Spec/x.rb", "pkg/testdata/golden.txt"],
    ...["src/FooTest.java", "spec/x.rb", "src/__snapshots__/x.snap", ".github/workflows/ci.yml"],
    ...["vitest.config.ts", "sub/pytest.ini", "Makefile", "Cargo.toml", "δοκιμές/x.test.ts"],
    ...["test.js", "app/tests.py", "src/tests.rs", "vite.config.ts", ".npmrc", "tsconfig.json"],
    ...["src/.gitattributes", ".cargo/config.toml", "app/build.gradle.kts", "phpunit.xml.dist"],
  ])("have %s among them", (file) => {
    expect(measuresIn({ files: [file], existed: [file], scope: ["."], commands: [] })).toEqual([
      file,
    ]);
  });

  it.each([
    "src/latest.ts",
    "src/Latest.java",
    "src/contest/a.ts",
    "docs/testing-guide.md",
    "src/inspect.ts",
    "src/protest.js",
    "docs/spec.md",
    "docs/Makefile.md",
    "src/my-package.json.ts",
  ])("do not have %s among them", (file) => {
    expect(measuresIn({ files: [file], existed: [file], scope: ["."], commands: [] })).toEqual([]);
  });

  it("have the program that a check starts, and not the files that it only looks at", () => {
    const commands = ["./ci/verify.sh fast && node tools/check.mjs", "grep -q καλό src/x.txt"];
    const files = ["ci/verify.sh", "tools/check.mjs", "src/x.txt"];
    expect(measuresIn({ files, existed: files, scope: ["."], commands })).toEqual([
      "ci/verify.sh",
      "tools/check.mjs",
    ]);
  });
});

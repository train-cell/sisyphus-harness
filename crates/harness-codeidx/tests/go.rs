//! Callers and tests in Go modules. The worst answer is `is_complete` although a caller is missing: each test whose name begins with `never`
//! has a caller, and the graph finds it, or says that it does not know everything.
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::Project;
use harness_codeidx::{GapKind, Graph, Kind};
use std::process::Command;

const MODULE: (&str, &str) = (
    "go.mod",
    "module example.com/bank\n\ngo 1.26\n\nrequire (\n\tgithub.com/spf13/cobra v1.10.1 // indirect\n)\n",
);
/// A module that needs no other one.
const ALONE: (&str, &str) = ("go.mod", "module example.com/bank\n\ngo 1.26\n");
const RUN: (&str, &str) = ("jobs/jobs.go", "package jobs\n\nfunc Run() {}\n");
/// A type whose method is named as in no interface of the language.
const JOB: (&str, &str) = (
    "jobs/job.go",
    "package jobs\n\ntype Job struct{}\n\nfunc (j Job) start() {}\n",
);

/// `Project::callers` of `asked`, when `main.go` has this text and stands beside the package `jobs`.
fn callers(asked: &str, main: &str) -> (Vec<String>, bool, Vec<GapKind>) {
    of(&[MODULE, RUN, JOB, ("main.go", main)], asked)
}

fn of(files: &[(&str, &str)], asked: &str) -> (Vec<String>, bool, Vec<GapKind>) {
    let project = Project::of(files);
    let impact = project.impact(asked, 1);
    let gaps = impact.gaps.iter().map(|gap| gap.kind).collect();
    (project.callers(asked), impact.is_complete, gaps)
}

fn bank() -> Project {
    Project::of(&[
        MODULE,
        (
            "money/money.go",
            "package money\n\nconst ΦΠΑ = 24\n\ntype Euro struct{ cents int64 }\n\nfunc New(cents int64) Euro { return Euro{cents: checked(cents)} }\n\nfunc (e Euro) Cents() int64 { return e.cents }\n\nfunc (e *Euro) Plus(other Euro) { e.cents += e.Cents() + other.Cents() }\n",
        ),
        (
            "money/check.go",
            "package money\n\n// A word about it.\nfunc checked(cents int64) int64 { return cents }\n",
        ),
        (
            "ledger/ledger.go",
            "package ledger\n\nimport (\n\t\"fmt\"\n\n\tgeld \"example.com/bank/money\"\n)\n\ntype Ledger struct{ rows []geld.Euro }\n\nfunc (l *Ledger) Add(much geld.Euro) {\n\tl.rows = append(l.rows, much)\n\tl.log()\n}\n\nfunc (l *Ledger) log() { fmt.Println(len(l.rows) * geld.ΦΠΑ) }\n\nfunc Write() int64 {\n\tl := &Ledger{}\n\tl.Add(geld.New(1))\n\treturn 0\n}\n",
        ),
        (
            "ledger/ledger_test.go",
            "package ledger_test\n\nimport (\n\t\"testing\"\n\n\t\"example.com/bank/ledger\"\n)\n\nfunc TestWrite(t *testing.T) {\n\tif ledger.Write() != 0 {\n\t\tt.Fatal(\"no\")\n\t}\n}\n",
        ),
    ])
}

#[test]
fn callers_are_found_in_the_package_and_through_an_import_with_another_name() {
    let bank = bank();
    assert_eq!(bank.callers("checked"), ["money/money.go New"]);
    assert_eq!(bank.callers("New"), ["ledger/ledger.go Write"]);
    assert_eq!(bank.callers("ΦΠΑ"), ["ledger/ledger.go Ledger.log"]);
    let types = bank.callers("Euro");
    for user in [
        "ledger/ledger.go Ledger",
        "ledger/ledger.go Ledger.Add",
        "money/money.go New",
    ] {
        assert!(types.iter().any(|one| one == user), "{user}: {types:?}");
    }
}

#[test]
fn a_method_knows_its_own_value_and_nobody_knows_another_one() {
    let bank = bank();
    assert_eq!(bank.callers("Ledger.log"), ["ledger/ledger.go Ledger.Add"]);
    assert_eq!(bank.callers("Ledger.Add"), ["ledger/ledger.go Write?"]);
    assert_eq!(bank.callers("Euro.Cents"), ["money/money.go Euro.Plus"]);
}

#[test]
fn tests_are_found_over_two_steps() {
    let bank = bank();
    assert_eq!(bank.tests("Write", 1), ["ledger/ledger_test.go TestWrite"]);
    assert_eq!(
        bank.tests("money/money.go", 2),
        ["ledger/ledger_test.go TestWrite"]
    );
    assert!(bank.impact("New", 2).is_complete);
}

#[test]
fn a_value_that_hides_the_receiver_is_not_the_receiver() {
    let text = "package main\n\ntype Many struct{ all []Job }\n\nfunc (j Many) start() {\n\tfor _, j := range j.all {\n\t\tj.start()\n\t}\n}\n\ntype Job struct{}\n\nfunc (j Job) start() {}\n";
    let (found, _, _) = of(&[MODULE, ("main.go", text)], "Job.start");
    assert_eq!(found, ["main.go Many.start?"]);
}

#[test]
fn a_name_of_somebody_else_leads_nowhere() {
    let main = "package main\n\nimport (\n\t\"net/jobs\"\n\t\"github.com/spf13/cobra\"\n)\n\nfunc main() {\n\tjobs.Run()\n\tcobra.Run()\n}\n";
    assert_eq!(callers("Run", main), (Vec::new(), true, Vec::new()));
}

#[test]
fn a_function_of_another_package_with_the_same_name_is_another_one() {
    let other = (
        "other/other.go",
        "package other\n\nfunc Run() {}\n\nfunc Go() { Run() }\n",
    );
    let project = Project::of(&[MODULE, RUN, other]);
    assert_eq!(project.callers("Run"), ["other/other.go Go"]);
    let impact = project.impact("jobs/jobs.go", 1);
    assert!(impact.callers.is_empty() && impact.is_complete);
}

#[test]
fn never_silent_about_a_name_that_is_made_at_run_time() {
    let main = "package main\n\nimport \"reflect\"\n\nfunc main() {\n\treflect.ValueOf(job).MethodByName(name()).Call(nil)\n}\n";
    let (_, is_complete, gaps) = callers("Job.start", main);
    assert!(!is_complete && gaps.contains(&GapKind::DynamicCall));
    let plugin = "package main\n\nimport \"plugin\"\n\nfunc main() {\n\topened, _ := plugin.Open(\"a\")\n\topened.Lookup(name())\n}\n";
    assert!(!callers("Run", plugin).1);
    // `flag.Lookup(name)` finds no function.
    let flag = plugin.replace("plugin", "flag");
    assert!(callers("Run", &flag).1);
    // What has no name at all here finds only methods that everybody can call.
    let nth = main.replace("MethodByName(name())", "Method(0)");
    let start = JOB.1.replace("start", "Start");
    let files = [
        MODULE,
        ("jobs/job.go", start.as_str()),
        ("main.go", nth.as_str()),
    ];
    assert!(!of(&files, "Job.Start").1);
}

#[test]
fn never_blind_for_a_name_in_a_text() {
    let main = "package main\n\nimport \"reflect\"\n\nfunc main() {\n\treflect.ValueOf(job).MethodByName(\"start\").Call(nil)\n}\n";
    assert_eq!(callers("Job.start", main).0, ["main.go main?"]);
    let plugin = "package main\n\nfunc main() {\n\topened.Lookup(`Run`)\n}\n";
    assert_eq!(callers("Run", plugin).0, ["main.go main?"]);
    // A type without a name in another one is a field with the name of the type.
    let field = main.replace("MethodByName(\"start\")", "FieldByName(\"Job\")");
    let found = callers("Job", &field).0;
    assert_eq!(found, ["jobs/job.go Job.start", "main.go main?"]);
}

#[test]
fn never_silent_about_a_template_that_calls_methods() {
    let main = "package main\n\nimport \"text/template\"\n\nfunc main() {\n\ttemplate.Must(template.New(\"x\").Parse(\"{{.Start}}\")).Execute(out, job)\n}\n";
    let start = JOB.1.replace("start", "Start");
    let files = [MODULE, ("jobs/job.go", start.as_str()), ("main.go", main)];
    assert!(!of(&files, "Job.Start").1);
    for name in ["page.tmpl", "page.gotmpl", "page.gohtml"] {
        let page = (name, "{{.Start}}\n");
        assert!(!of(&[MODULE, JOB, page], "Job.start").1, "{name}");
    }
}

#[test]
fn never_silent_about_code_of_another_language() {
    let linked = "package main\n\nimport _ \"unsafe\"\n\n//go:linkname run example.com/bank/jobs.Run\nfunc run()\n\nfunc main() { run() }\n";
    assert!(!callers("Run", linked).1);
    for mark in ["//export Give", "//go:wasmexport give"] {
        let given = format!("package main\n\n{mark}\nfunc Give() {{}}\n\nfunc main() {{}}\n");
        assert!(!of(&[MODULE, ("main.go", &given)], "Give").1, "{mark}");
    }
    let assembler = ("jobs/run_arm64.s", "TEXT ·run(SB), $0\n\tCALL ·Run(SB)\n");
    assert!(!of(&[MODULE, RUN, assembler], "Run").1);
}

#[test]
fn never_complete_for_what_the_language_calls_itself() {
    let text = "package main\n\ntype Euro struct{}\n\nfunc (e Euro) String() string { return \"\" }\n\nfunc init() {}\n\nfunc main() {}\n";
    for asked in ["Euro.String", "init", "main"] {
        let (_, is_complete, gaps) = of(&[MODULE, ("main.go", text)], asked);
        assert!(
            !is_complete && gaps.contains(&GapKind::ImplicitUse),
            "{asked}: {gaps:?}"
        );
    }
    assert!(!of(&[ALONE, ("main.go", text)], "Euro.String").1);
}

#[test]
fn never_complete_for_a_method_that_code_from_outside_can_ask_for() {
    // `Start` is asked for by `net/smtp`, `Multiply` by `net/rpc` and by nobody who says its name, and `Ώθησε` by `reflect`.
    for name in [
        "Start",
        "Lock",
        "ReadAt",
        "Header",
        "RGBA",
        "Multiply",
        "Ώθησε",
    ] {
        let text = format!("package jobs\n\ntype Job struct{{}}\n\nfunc (j Job) {name}() {{}}\n");
        for module in [MODULE, ALONE] {
            let (_, is_complete, gaps) =
                of(&[module, ("jobs/job.go", &text)], &format!("Job.{name}"));
            assert!(
                !is_complete && gaps == [GapKind::ImplicitUse],
                "{name}: {gaps:?}"
            );
        }
    }
    assert!(
        of(&[MODULE, JOB], "Job.start").1,
        "a small letter: nobody outside can ask for it"
    );
}

#[test]
fn never_blind_for_a_call_through_an_interface() {
    let main = "package main\n\ntype starter interface{ start() }\n\nfunc main() {\n\tvar one starter = made()\n\tone.start()\n}\n";
    assert_eq!(callers("Job.start", main).0, ["main.go main?"]);
}

#[test]
fn never_blind_for_a_type_inside_of_another_one() {
    let main = "package main\n\nimport \"example.com/bank/jobs\"\n\ntype Big struct {\n\t*jobs.Job\n}\n\nfunc (b *Big) run() { b.start() }\n\nfunc main() { (*Big).start(made()) }\n";
    let found = callers("Job.start", main).0;
    assert!(
        found.iter().any(|one| one.starts_with("main.go Big.run")),
        "{found:?}"
    );
    assert!(
        found.iter().any(|one| one.starts_with("main.go main")),
        "{found:?}"
    );
}

#[test]
fn never_blind_for_a_function_that_is_handed_on() {
    for body in [
        "\tf := jobs.Run\n\tf()",
        "\tall := map[string]func(){\"run\": jobs.Run}\n\tall[\"run\"]()",
        "\tgo jobs.Run()",
        "\tdefer jobs.Run()",
        "\tother(jobs.Run)",
        "\tdefer func() { jobs.Run() }()",
        "\tjobs.Run[int]()",
        "\t(jobs.Run)()",
    ] {
        let main = format!(
            "package main\n\nimport \"example.com/bank/jobs\"\n\nfunc main() {{\n{body}\n}}\n"
        );
        assert_eq!(callers("Run", &main).0, ["main.go main"], "{body}");
    }
    let top =
        "package main\n\nimport \"example.com/bank/jobs\"\n\nvar first, second = jobs.Run, 2\n";
    assert_eq!(callers("Run", top).0, ["main.go first"]);
}

#[test]
fn never_blind_for_a_package_whose_names_come_in_alone() {
    let main = "package main\n\nimport . \"example.com/bank/jobs\"\n\nfunc main() { Run() }\n";
    assert_eq!(callers("Run", main).0, ["main.go main"]);
}

#[test]
fn never_blind_for_a_package_with_another_name_than_its_folder() {
    let files = [
        MODULE,
        ("go-jobs/jobs.go", "package jobs\n\nfunc Run() {}\n"),
        ("jobs2/v2/jobs.go", "package jobs2\n\nfunc Run2() {}\n"),
        (
            "main.go",
            "package main\n\nimport (\n\t\"example.com/bank/go-jobs\"\n\t\"example.com/bank/jobs2/v2\"\n)\n\nfunc main() {\n\tjobs.Run()\n\tjobs2.Run2()\n}\n",
        ),
    ];
    assert_eq!(of(&files, "Run").0, ["main.go main?"]);
    assert_eq!(of(&files, "Run2").0, ["main.go main"]);
}

#[test]
fn never_blind_for_a_copy_of_another_module_in_the_project() {
    let mut project = Project::of(&[
        MODULE,
        (
            "vendor/github.com/spf13/cobra/cobra.go",
            "package cobra\n\nfunc Execute() {}\n",
        ),
        (
            "main.go",
            "package main\n\nimport \"github.com/spf13/cobra\"\n\nfunc main() { cobra.Execute() }\n",
        ),
    ]);
    // Without git nobody can say whether the folder `vendor` belongs to the project.
    let mut git = Command::new("git");
    let git = git.args(["init", "--quiet"]).current_dir(project.root());
    assert!(git.status().unwrap().success());
    project.update();
    assert_eq!(project.callers("Execute"), ["main.go main"]);
}

#[test]
fn never_blind_for_a_value_with_the_name_of_a_package() {
    for (head, body) in [
        ("func main()", "\turl := made()\n\turl.start()"),
        ("func main(url Job)", "\turl.start()"),
        (
            "func main()",
            "\tfor url := range all {\n\t\turl.start()\n\t}",
        ),
        ("func main()", "\tvar a, url = 1, made()\n\turl.start()"),
        ("func main()", "\tfunc(url Job) { url.start() }(made())"),
        (
            "func main()",
            "\tselect {\n\tcase url := <-all:\n\t\turl.start()\n\t}",
        ),
        (
            "func main()",
            "\tswitch url := made().(type) {\n\tcase Job:\n\t\turl.start()\n\t}",
        ),
        ("func main() (url Job)", "\turl.start()\n\treturn"),
    ] {
        let main = format!("package main\n\nimport \"net/url\"\n\n{head} {{\n{body}\n}}\n");
        assert_eq!(
            callers("Job.start", &main).0,
            ["main.go main?"],
            "{head} {body}"
        );
    }
}

#[test]
fn a_name_that_is_made_is_no_use_of_the_old_one() {
    let main = "package main\n\nfunc row() {}\n\nfunc main() {\n\trow, other := 1, 2\n\tfor row := range 3 {\n\t}\n}\n\ntype T struct{}\n\nfunc list() { type row struct{} }\n";
    let near = ("near.go", "package main\n\nfunc use() { row() }\n");
    assert_eq!(
        of(&[MODULE, ("main.go", main), near], "row").0,
        ["near.go use"]
    );
}

#[test]
fn several_names_in_one_line_are_several_symbols() {
    let text = "package main\n\nconst first, second = 1, 2\n\nfunc main() { print(second) }\n";
    let project = Project::of(&[MODULE, ("main.go", text)]);
    assert_eq!(project.callers("second"), ["main.go main"]);
    assert_eq!(project.callers("first"), [""; 0]);
    // The sign between the names is none of them.
    assert!(Graph::of(&project.index).search(",", 9).is_empty());
}

#[test]
fn a_type_with_a_type_in_brackets_has_its_methods() {
    let text = "package main\n\ntype List[T any] struct{}\n\nfunc (l *List[T]) add(one T) { l.grow() }\n\nfunc (l *List[T]) grow() {}\n";
    let found = of(&[MODULE, ("main.go", text)], "List.grow").0;
    assert_eq!(found, ["main.go List.add"]);
}

#[test]
fn never_sure_in_a_project_that_does_not_name_its_module() {
    let main = "package main\n\nimport \"bank/jobs\"\n\nfunc main() { jobs.Run() }\n";
    let found = of(
        &[("src/bank/jobs/jobs.go", RUN.1), ("src/main/main.go", main)],
        "Run",
    )
    .0;
    assert_eq!(found, ["src/main/main.go main?"]);
}

#[test]
fn never_silent_about_a_package_of_the_project_that_is_not_there() {
    let main = "package main\n\nimport \"example.com/bank/made\"\n\nfunc main() { made.Run() }\n";
    let (found, is_complete, _) = callers("Run", main);
    assert!(!is_complete || found == ["main.go main?"], "{found:?}");
}

#[test]
fn never_blind_for_the_same_function_in_files_for_two_systems() {
    let files = [
        MODULE,
        (
            "jobs/run_linux.go",
            "//go:build linux\n\npackage jobs\n\nfunc stop() {}\n",
        ),
        (
            "jobs/run_darwin.go",
            "//go:build darwin\n\npackage jobs\n\nfunc stop() {}\n",
        ),
        ("jobs/jobs.go", "package jobs\n\nfunc Run() { stop() }\n"),
    ];
    assert_eq!(of(&files, "stop").0, ["jobs/jobs.go Run"]);
    let project = Project::of(&files);
    let linux = project.impact("jobs/run_linux.go", 1);
    assert_eq!(common::short(&linux.callers), ["jobs/jobs.go Run"]);
}

#[test]
fn never_blind_for_a_value_that_hides_the_receiver_in_a_function_inside() {
    let text = "package main\n\ntype Many struct{}\n\nfunc (j Many) start() { each(func(j Job) { j.start() }) }\n\ntype Job struct{}\n\nfunc (j Job) start() {}\n";
    let found = of(&[MODULE, ("main.go", text)], "Job.start").0;
    assert_eq!(found, ["main.go Many.start?"]);
}

#[test]
fn never_blind_for_an_interface_inside_of_another_one() {
    let text = "package main\n\ntype starter interface{ start() }\n\ntype big interface{ starter }\n\nfunc main() { big.start(made()) }\n";
    let found = of(&[MODULE, ("main.go", text)], "starter.start").0;
    assert_eq!(found, ["main.go main"]);
}

#[test]
fn never_blind_for_the_package_in_the_folder_of_the_module() {
    let files = [
        MODULE,
        ("bank.go", "package bank\n\nfunc Open() {}\n"),
        (
            "tool/main.go",
            "package main\n\nimport \"example.com/bank\"\n\nfunc main() { bank.Open() }\n",
        ),
    ];
    assert_eq!(of(&files, "Open").0, ["tool/main.go main"]);
}

#[test]
fn never_blind_for_a_package_whose_name_looks_like_a_version() {
    let files = [
        MODULE,
        ("v/v.go", "package v\n\nfunc Run() {}\n"),
        (
            "main.go",
            "package main\n\nimport \"example.com/bank/v\"\n\nfunc main() { v.Run() }\n",
        ),
    ];
    assert_eq!(of(&files, "Run").0, ["main.go main"]);
}

#[test]
fn only_a_function_that_the_language_runs_as_a_test_is_a_test() {
    let text = "package jobs\n\nfunc TestRun() {}\n\nfunc Test_run() {}\n\nfunc Example() {}\n\nfunc Testing() {}\n\nfunc helper() {}\n";
    let project = Project::of(&[MODULE, ("jobs/a_test.go", text), ("jobs/b.go", text)]);
    let graph = Graph::of(&project.index);
    let mut tests: Vec<String> = graph
        .search("e", 99)
        .iter()
        .filter(|(_, symbol)| symbol.kind == Kind::Test)
        .map(|(path, symbol)| format!("{path} {}", symbol.name))
        .collect();
    tests.sort_unstable();
    let runs = ["Example", "TestRun", "Test_run"];
    assert_eq!(tests, runs.map(|name| format!("jobs/a_test.go {name}")));
}

#[test]
fn never_silent_about_a_missing_package_of_one_of_several_modules() {
    let main = "package main\n\nimport \"example.com/bank/made\"\n\nfunc main() { made.Run() }\n";
    let other = ("tools/go.mod", "module example.com/tools\n\ngo 1.26\n");
    let (found, is_complete, _) = of(&[MODULE, other, RUN, ("main.go", main)], "Run");
    assert!(!is_complete || found == ["main.go main?"], "{found:?}");
}

#[test]
fn each_caller_is_named_once_when_a_module_stands_in_another_one() {
    let inner = ("jobs/go.mod", "module example.com/bank/jobs\n\ngo 1.26\n");
    let main = "package main\n\nimport \"example.com/bank/jobs\"\n\nfunc main() { jobs.Run() }\n";
    let found = of(&[MODULE, inner, RUN, ("main.go", main)], "Run").0;
    assert_eq!(found, ["main.go main"]);
}

#[test]
fn a_project_that_does_not_name_its_module_knows_the_packages_of_the_language() {
    let main = "package main\n\nimport (\n\t\"net/jobs\"\n\n\t\"github.com/else/work\"\n)\n\nfunc main() {\n\tjobs.Run()\n\twork.Stop()\n}\n";
    let own = |name: &str| format!("package own\n\nfunc {name}() {{}}\n");
    let (run, stop) = (own("Run"), own("Stop"));
    let files = [
        ("a/own/run.go", run.as_str()),
        ("a/own/stop.go", stop.as_str()),
        ("main.go", main),
    ];
    assert_eq!(of(&files, "Run"), (Vec::new(), true, Vec::new()));
    // The path of a module of somebody else can be the name that nobody has written down here.
    let (found, is_complete, _) = of(&files, "Stop");
    assert!(!is_complete || !found.is_empty());
}

#[test]
fn never_takes_a_folder_for_another_one_that_ends_alike() {
    let main = "package main\n\nimport \"bank/jobs\"\n\nfunc main() { jobs.Run() }\n";
    let files = [
        ("src/bank/jobs/jobs.go", RUN.1),
        ("src/mybank/jobs/jobs.go", RUN.1),
        ("src/main/main.go", main),
    ];
    let project = Project::of(&files);
    let of_file = |path: &str| common::short(&project.impact(path, 1).callers);
    assert_eq!(of_file("src/bank/jobs/jobs.go"), ["src/main/main.go main?"]);
    assert_eq!(of_file("src/mybank/jobs/jobs.go"), [""; 0]);
}

#[test]
fn never_blind_for_a_second_name_of_a_type() {
    let text = "package main\n\ntype Job struct{}\n\nfunc (j Job) start() {}\n\ntype Same = Job\n\nfunc main() { Same.start(made()) }\n";
    let files = [MODULE, ("main.go", text)];
    assert_eq!(of(&files, "Job.start").0, ["main.go main"]);
}

#[test]
fn a_type_with_fields_is_another_kind_than_the_others() {
    let text = "package main\n\ntype oneA struct{}\n\ntype oneB int\n\ntype oneC interface{}\n";
    let project = Project::of(&[MODULE, ("main.go", text)]);
    let found = Graph::of(&project.index).search("one", 9);
    let kinds: Vec<Kind> = found.iter().map(|(_, symbol)| symbol.kind).collect();
    assert_eq!(kinds, [Kind::Class, Kind::Type, Kind::Type]);
}

#[test]
fn never_silent_about_a_name_that_a_package_of_the_project_does_not_have() {
    // Nothing names a module here, so the package looks like one of the language.
    let main = "package main\n\nimport \"bank/jobs\"\n\nfunc main() { jobs.Stop() }\n";
    let files = [
        ("src/bank/jobs/jobs.go", RUN.1),
        ("src/bank/made/made.go", "package made\n\nfunc Stop() {}\n"),
        ("src/main/main.go", main),
    ];
    let (found, is_complete, _) = of(&files, "Stop");
    assert!(!is_complete || !found.is_empty(), "{found:?}");
}

#[test]
fn a_field_with_the_name_of_a_type_brings_none_of_its_methods() {
    let text = "package main\n\ntype Job struct{}\n\nfunc (j Job) start() {}\n\ntype Big struct {\n\tJob int\n}\n\nfunc main() { Big.start(made()) }\n";
    let found = of(&[MODULE, ("main.go", text)], "Job.start").0;
    assert!(!found.contains(&"main.go main".to_owned()), "{found:?}");
}

/// A package in which a function and a method have the same name.
const BOTH: (&str, &str) = (
    "jobs/jobs.go",
    "package jobs\n\ntype Job struct{}\n\nfunc New() Job { return Job{} }\n\nfunc run() {}\n\nfunc Run() {}\n\nfunc (j Job) Run() {}\n",
);

#[test]
fn never_blind_for_a_value_with_the_name_of_its_own_package() {
    for (head, body) in [
        ("func main()", "\tjobs := jobs.New()\n\tjobs.Run()"),
        ("func main(jobs jobs.Job)", "\tjobs.Run()"),
        (
            "func main()",
            "\tfor _, jobs := range all {\n\t\tjobs.Run()\n\t}",
        ),
    ] {
        let main =
            format!("package main\n\nimport \"example.com/bank/jobs\"\n\n{head} {{\n{body}\n}}\n");
        let files = [MODULE, BOTH, ("main.go", main.as_str())];
        assert_eq!(of(&files, "Job.Run").0, ["main.go main?"], "{head} {body}");
        // It can still be the function of the package.
        let project = Project::of(&files);
        let all = common::short(&project.impact("jobs/jobs.go", 1).callers);
        assert!(!all.is_empty(), "{head} {body}");
    }
}

#[test]
fn never_blind_for_a_value_with_the_name_of_a_type() {
    let text = "package main\n\ntype job struct{}\n\nfunc (j job) start() {}\n\ntype other struct{}\n\nfunc (o other) start() {}\n\nfunc main(job other) { job.start() }\n";
    let found = of(&[MODULE, ("main.go", text)], "other.start").0;
    assert_eq!(found, ["main.go main?"]);
}

#[test]
fn never_blind_for_a_value_that_is_called_like_the_receiver_of_another_language() {
    for name in ["self", "this"] {
        let text = format!(
            "package main\n\ntype Many struct{{}}\n\nfunc (j Many) start() {{}}\n\nfunc (j Many) all({name} Job) {{ {name}.start() }}\n\ntype Job struct{{}}\n\nfunc (j Job) start() {{}}\n"
        );
        let found = of(&[MODULE, ("main.go", &text)], "Job.start").0;
        assert_eq!(found, ["main.go Many.all?"], "{name}");
    }
}

/// The same module twice, as it is after somebody has copied a folder.
fn copies() -> Vec<(String, String)> {
    let one = |folder: &str| {
        [
            ("go.mod", "module example.com/shop\n\ngo 1.26\n"),
            ("fees/fee.go", "package fees\n\nfunc Fee() int { return 1 }\n"),
            (
                "cart/cart.go",
                "package cart\n\nimport \"example.com/shop/fees\"\n\nfunc Total() int { return fees.Fee() }\n",
            ),
        ]
        .map(|(path, text)| (format!("{folder}/{path}"), text.to_owned()))
    };
    [one("now"), one("old")].concat()
}

fn of_file(files: &[(String, String)], path: &str) -> Vec<String> {
    let files: Vec<(&str, &str)> = files
        .iter()
        .map(|(path, text)| (path.as_str(), text.as_str()))
        .collect();
    common::short(&Project::of(&files).impact(path, 1).callers)
}

#[test]
fn never_blind_for_a_module_that_is_there_twice() {
    let mut files = copies();
    for folder in ["now", "old"] {
        let found = of_file(&files, &format!("{folder}/fees/fee.go"));
        assert_eq!(found, [format!("{folder}/cart/cart.go Total")]);
    }
    // One that stands in neither of them can mean both, also in the folder of one.
    for place in ["tool", "now/tool"] {
        let more = [
            (
                format!("{place}/go.mod"),
                "module example.com/tool\n".to_owned(),
            ),
            (
                format!("{place}/main.go"),
                "package main\n\nimport \"example.com/shop/fees\"\n\nfunc main() { fees.Fee() }\n"
                    .to_owned(),
            ),
        ];
        files.extend(more);
    }
    for folder in ["now", "old"] {
        let found = of_file(&files, &format!("{folder}/fees/fee.go"));
        let own = format!("{folder}/cart/cart.go Total");
        let mut wanted = [own.as_str(), "now/tool/main.go main?", "tool/main.go main?"];
        wanted.sort_unstable();
        assert_eq!(found, wanted);
    }
}

#[test]
fn never_blind_for_a_folder_that_stands_in_for_a_module() {
    let main = "package main\n\nimport \"example.com/lib/jobs\"\n\nfunc main() { jobs.Run() }\n";
    let app = "module example.com/app\n\nrequire example.com/lib v0.0.0\n\n";
    for (nth, line) in [
        "replace example.com/lib => ./third/lib",
        "replace example.com/lib v0.0.0 => ./third/lib // for now",
        "replace \"example.com/lib\" => `./third/lib/`",
        "replace (\n\tgithub.com/x/y => github.com/x/z v1.0.0\n\texample.com/lib => ./third/lib\n)",
        "replace(\n\texample.com/lib/jobs => ./app/../third/lib/jobs\n)",
    ]
    .iter()
    .enumerate()
    {
        let text = format!("{app}{line}\n");
        let mut files = vec![
            ("go.mod", text.as_str()),
            ("third/lib/jobs/jobs.go", RUN.1),
            ("main.go", main),
        ];
        assert_eq!(of(&files, "Run").0, ["main.go main"], "{nth}: {line}");
        // The folder says another name of itself.
        files.push(("third/lib/go.mod", "module example.com/fork\n"));
        assert_eq!(of(&files, "Run").0, ["main.go main"], "{nth}: {line}");
    }
    // The same for all modules that a person works on.
    let files = [
        (
            "go.work",
            "go 1.26\n\nuse ./app\n\nreplace example.com/lib => ./third/lib\n",
        ),
        ("app/go.mod", app),
        ("app/main.go", main),
        ("third/lib/go.mod", "module example.com/fork\n"),
        ("third/lib/jobs/jobs.go", RUN.1),
    ];
    assert_eq!(of(&files, "Run").0, ["app/main.go main"]);
    // From a module beside it.
    let files = [
        (
            "app/go.mod",
            "module example.com/app\n\nreplace example.com/lib => ../third/lib\n",
        ),
        ("app/main.go", main),
        ("third/lib/jobs/jobs.go", RUN.1),
    ];
    assert_eq!(of(&files, "Run").0, ["app/main.go main"]);
}

#[test]
fn never_silent_about_a_package_that_is_missing_in_such_a_folder() {
    let text = "module example.com/app\n\nreplace example.com/lib => ./third/lib\n";
    let main = "package main\n\nimport \"example.com/lib/made\"\n\nfunc main() { made.Run() }\n";
    let files = [
        ("go.mod", text),
        ("third/lib/jobs/jobs.go", RUN.1),
        ("main.go", main),
    ];
    let (found, is_complete, _) = of(&files, "Run");
    assert!(!is_complete || found == ["main.go main?"], "{found:?}");
    // A folder outside of the project holds nothing of it.
    let away = text.replace("./third", "../third");
    let files = [("go.mod", away.as_str()), RUN, ("main.go", main)];
    assert_eq!(of(&files, "Run"), (Vec::new(), true, Vec::new()));
}

#[test]
fn never_blind_for_an_interface_that_a_type_has_in_it() {
    for (more, call) in [
        (
            "type Big struct{ starter }",
            "func (b Big) run() { b.start() }",
        ),
        (
            "type Big struct{ *Mid }\n\ntype Mid struct{ starter }",
            "func (b *Big) run() { b.start() }",
        ),
        (
            "type Big struct{}",
            "func (b Big) run() { starter.start(made()) }",
        ),
        (
            "type Big struct{}\n\ntype again = starter",
            "func (b Big) run() { again.start(made()) }",
        ),
        (
            "type Big struct{}\n\ntype more interface{ starter }",
            "func (b Big) run() { f := more.start; f(made()) }",
        ),
    ] {
        let text = format!(
            "package main\n\ntype starter interface{{ start() }}\n\n{more}\n\n{call}\n\ntype Job struct{{}}\n\nfunc (j Job) start() {{}}\n"
        );
        let files = [MODULE, ("main.go", text.as_str())];
        assert_eq!(of(&files, "Job.start").0, ["main.go Big.run?"], "{call}");
        assert_eq!(of(&files, "starter.start").0, ["main.go Big.run"], "{call}");
        // Nobody outside can ask for a small letter, also when it stands in an interface.
        assert!(of(&files, "starter.start").1, "{call}");
    }
    // A type that has the method itself does not ask others for it.
    let text = "package main\n\ntype starter interface{ start() }\n\ntype Big struct{ starter }\n\nfunc (b Big) start() {}\n\nfunc (b Big) run() { b.start() }\n\ntype Job struct{}\n\nfunc (j Job) start() {}\n";
    assert_eq!(
        of(&[MODULE, ("main.go", text)], "Job.start"),
        (Vec::new(), true, Vec::new())
    );
}

#[test]
fn never_blind_for_a_package_that_is_called_like_a_value_of_another_language() {
    for name in ["console", "process", "set", "list", "crypto", "str"] {
        let own = format!("package {name}\n\nfunc Log() {{}}\n");
        let main = format!(
            "package main\n\nimport \"example.com/bank/go-it\"\n\nfunc main() {{ {name}.Log() }}\n"
        );
        let files = [
            MODULE,
            ("go-it/it.go", own.as_str()),
            ("main.go", main.as_str()),
        ];
        assert_eq!(of(&files, "Log").0, ["main.go main?"], "{name}");
    }
}

#[test]
fn never_blind_for_an_old_name_that_a_loop_writes() {
    for body in [
        "\tfor row = range 3 {\n\t}",
        "\tfor _, row = range all {\n\t}",
        "\tselect {\n\tcase row = <-all:\n\t}",
        "\trow = 3",
        "\trow++",
    ] {
        let main = format!("package main\n\nvar row int\n\nfunc main() {{\n{body}\n}}\n");
        assert_eq!(
            of(&[MODULE, ("main.go", &main)], "row").0,
            ["main.go main"],
            "{body}"
        );
    }
    let made =
        "package main\n\nvar row int\n\nfunc main() {\n\tselect {\n\tcase row := <-all:\n\t}\n}\n";
    assert_eq!(of(&[MODULE, ("main.go", made)], "row").0, [""; 0]);
}

#[test]
fn never_blind_for_a_module_that_has_its_name_in_brackets() {
    let module = (
        "go.mod",
        "module (\n\texample.com/bank // here\n)\n\nrequire (\n\tgithub.com/x/y v1.0.0\n)\n",
    );
    let main = "package main\n\nimport \"example.com/bank/jobs\"\n\nfunc main() { jobs.Run() }\n";
    assert_eq!(
        of(&[module, RUN, ("main.go", main)], "Run").0,
        ["main.go main"]
    );
}

#[test]
fn never_blind_when_another_type_with_the_same_name_has_the_method() {
    let other = (
        "other/big.go",
        "package other\n\ntype Big struct{}\n\nfunc (b Big) start() {}\n",
    );
    for (within, call) in [
        ("Job", "func (b Big) run() { b.start() }"),
        ("starter", "func (b Big) run() { b.start() }"),
        ("Job", "func run() { Big.start(made()) }"),
    ] {
        let text = format!(
            "package jobs\n\ntype starter interface{{ start() }}\n\ntype Big struct{{ {within} }}\n\n{call}\n"
        );
        let (found, _, _) = of(&[MODULE, JOB, other, ("jobs/big.go", &text)], "Job.start");
        let user = if call.contains("(b Big)") {
            "Big.run"
        } else {
            "run"
        };
        assert_eq!(found, [format!("jobs/big.go {user}?")], "{within}: {call}");
    }
}

#[test]
fn a_loop_that_writes_the_receiver_leaves_it_the_receiver() {
    let text = "package main\n\ntype Job struct{}\n\nfunc (j Job) start() {}\n\nfunc (j Job) all() {\n\tfor _, j = range many {\n\t\tj.start()\n\t}\n}\n";
    let found = of(&[MODULE, ("main.go", text)], "Job.start").0;
    assert_eq!(found, ["main.go Job.all"]);
}

#[test]
fn an_interface_without_a_name_leaves_no_gap() {
    let text = "package jobs\n\nfunc use(one interface{ start() }) { one.start() }\n\nfunc other() {\n\ttype starter interface{ start() }\n}\n";
    let project = Project::of(&[MODULE, ("jobs/use.go", text)]);
    let impact = project.impact("jobs/use.go", 1);
    assert!(impact.is_complete, "{:?}", impact.gaps);
}

#[test]
fn never_blind_for_a_package_whose_name_begins_like_a_version() {
    for folder in ["vault", "v2x", "vx2", "v٢"] {
        let place = format!("{folder}/a.go");
        let package = format!("package {folder}\n\nfunc Run() {{}}\n");
        let main = format!(
            "package main\n\nimport \"example.com/bank/{folder}\"\n\nfunc main() {{ {folder}.Run() }}\n"
        );
        let files = [
            MODULE,
            (place.as_str(), package.as_str()),
            ("main.go", main.as_str()),
        ];
        assert_eq!(of(&files, "Run").0, ["main.go main"], "{folder}");
    }
}

#[test]
fn never_blind_for_a_name_beside_a_new_one() {
    for body in ["f := help\n\tf()", "f, g := 1, help", "f := any(help)"] {
        let text = format!("package main\n\nfunc help() {{}}\n\nfunc main() {{\n\t{body}\n}}\n");
        let found = of(&[MODULE, ("main.go", &text)], "help").0;
        assert_eq!(found, ["main.go main"], "{body}");
    }
}

#[test]
fn never_silent_about_a_plugin_beside_other_packages() {
    let main = "package main\n\nimport (\n\t\"fmt\"\n\t\"plugin\"\n)\n\nfunc main() {\n\topened, _ := plugin.Open(\"a\")\n\tfmt.Println(opened.Lookup(name()))\n}\n";
    let (_, is_complete, gaps) = callers("Run", main);
    assert!(!is_complete && gaps.contains(&GapKind::DynamicCall));
}

#[test]
fn never_blind_for_a_module_with_single_words_below_its_name() {
    let module = (
        "go.mod",
        "module example.com/bank\n\ngodebug (\n\tdefault=go1.21\n)\n\nexclude (\n\tx/y\n)\n",
    );
    let main = "package main\n\nimport \"example.com/bank/jobs\"\n\nfunc main() { jobs.Run() }\n";
    let found = of(&[module, RUN, ("main.go", main)], "Run");
    assert_eq!(found, (vec!["main.go main".to_owned()], true, Vec::new()));
}

/// The value to which a method belongs ends with the method, and where another value takes its name.
#[test]
fn never_sure_about_a_value_that_is_called_like_the_receiver_somewhere_else() {
    for (user, code) in [
        ("run", "func run() { j.start() }"),
        ("run", "func run() { x.start() }"),
        ("done", "var done = j.start()"),
        ("done", "var done = x.start()"),
        (
            "Job.all",
            "func (j Job) all() { for _, j := range many { x.start() } }",
        ),
    ] {
        let text =
            format!("package main\n\nfunc (j Job) start() {{}}\n\n{code}\n\ntype Job struct{{}}\n");
        let values =
            "package main\n\nvar j, x Other\n\ntype Other struct{}\n\nfunc (o Other) start() {}\n";
        for asked in ["Job.start", "Other.start"] {
            let files = [MODULE, ("a.go", values), ("main.go", text.as_str())];
            assert_eq!(
                of(&files, asked).0,
                [format!("main.go {user}?")],
                "{asked}: {code}"
            );
        }
    }
    let first =
        "package main\n\nvar done = x.start()\n\ntype Job struct{}\n\nfunc (j Job) start() {}\n";
    let found = of(&[MODULE, ("main.go", first)], "Job.start").0;
    assert_eq!(found, ["main.go done?"]);
}

/// What stands in a type inside of a function belongs to that type.
#[test]
fn never_blind_for_what_a_type_inside_of_a_function_has_in_it() {
    let text = "package jobs\n\nfunc make() {\n\ttype Big struct{ Job }\n\tBig.start(made())\n}\n";
    let found = of(&[MODULE, JOB, ("jobs/big.go", text)], "Job.start").0;
    assert_eq!(found, ["jobs/big.go make"]);
}

#[test]
fn never_blind_for_a_type_that_an_interface_asks_for() {
    let text = "package jobs\n\ntype keeper interface{ put(one Job) }\n";
    let found = of(
        &[
            MODULE,
            ("jobs/job.go", "package jobs\n\ntype Job int\n"),
            ("jobs/keep.go", text),
        ],
        "Job",
    )
    .0;
    assert_eq!(found, ["jobs/keep.go keeper.put"]);
}

/// `one.limit` is a field as a rule, and `one.limit()` can be the function that a variable of the package keeps.
#[test]
fn a_variable_can_be_what_is_called_on_a_value() {
    let limit = ("jobs/limit.go", "package jobs\n\nvar limit = many\n");
    let using = |body: &str| format!("package jobs\n\nfunc use(one other) {{ {body} }}\n");
    for (body, wanted) in [
        ("take(one.limit)", &[][..]),
        ("one.limit()", &["jobs/use.go use?"][..]),
        ("one.Lookup(\"limit\")", &["jobs/use.go use?"][..]),
    ] {
        let text = using(body);
        let (found, is_complete, _) = of(&[MODULE, limit, ("jobs/use.go", &text)], "limit");
        assert_eq!(found, wanted, "{body}");
        assert!(!is_complete || !wanted.is_empty(), "{body}");
    }
}

/// A package can only call the methods of others that begin with a large letter.
#[test]
fn a_type_from_outside_cannot_ask_for_a_small_method() {
    let text = "package jobs\n\nimport \"sync\"\n\ntype Job struct{ sync.Mutex }\n\nfunc (j Job) start() {}\n";
    let found = of(&[MODULE, ("jobs/job.go", text)], "Job.start");
    assert_eq!(found, (Vec::new(), true, Vec::new()));
}

#[test]
fn never_sure_that_a_value_is_a_package() {
    for import in [
        "\"example.com/bank/go-jobs\"",
        ". \"example.com/bank/go-jobs\"",
    ] {
        for value in ["x", "jobs"] {
            let main =
                format!("package main\n\nimport {import}\n\nfunc main() {{ {value}.Run() }}\n");
            let run = ("go-jobs/jobs.go", "package jobs\n\nfunc Run() {}\n");
            let found = of(&[MODULE, run, ("main.go", &main)], "Run").0;
            assert_eq!(found, ["main.go main?"], "{import} {value}");
        }
    }
}

#[test]
fn never_blind_for_a_module_whose_name_ends_with_a_sign() {
    let module = ("go.mod", "module example.com/bank_\n");
    let main = "package main\n\nimport \"example.com/bank_/jobs\"\n\nfunc main() { jobs.Run() }\n";
    assert_eq!(
        of(&[module, RUN, ("main.go", main)], "Run").0,
        ["main.go main"]
    );
}

#[test]
fn a_type_of_another_package_is_not_the_one_with_its_name_here() {
    let own = ("main/job.go", "package main\n\ntype Job struct{}\n");
    let using = "package main\n\nimport \"example.com/bank/jobs\"\n\nfunc use(one jobs.Job) {}\n";
    let project = Project::of(&[MODULE, JOB, own, ("main/use.go", using)]);
    assert!(project.impact("main/job.go", 1).callers.is_empty());
    let there = common::short(&project.impact("jobs/job.go", 1).callers);
    assert_eq!(there, ["main/use.go use"]);
}

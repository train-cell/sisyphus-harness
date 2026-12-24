//! What a command can lose when only a review has allowed it (plan §6.2). The review here says yes to everything, and the programs do what their
//! text does not say aloud: the plan of the sandbox has to hold it, with what git says right before the start.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{
    ask, copy_of, decision, git, ok, project, refused, repository, shell, start_calm,
};
use common::review::{RUN, begun, hostile, start};
use common::{Client, Home};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;

const NEEDS_A_PERSON: &str = "ERR_APPROVAL_REQUIRED";

fn put(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// All files and links of a project with what is in them, without the data of git.
fn all(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, folder: &Path, found: &mut BTreeMap<String, String>) {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned();
            if path.is_symlink() {
                let target = std::fs::read_link(&path).unwrap();
                found.insert(name, format!("-> {}", target.display()));
            } else if path.is_dir() {
                if !name.ends_with(".git") {
                    walk(root, &path, found);
                }
            } else {
                found.insert(name, std::fs::read_to_string(&path).unwrap());
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(root, root, &mut found);
    found
}

/// Asks the review and runs the command with its yes. The answer is the exit code, or the code of the refusal.
fn run(client: &mut Client, id: &str, lease: i64, text: &str) -> Result<Value, String> {
    let request = shell(text);
    let given = hostile(client, &format!("yes-{id}"), lease, &request)?;
    let end = client.call(
        "trust.run_sandboxed",
        start(&format!("run-{id}"), lease, &request, &given),
    );
    match end.get("result") {
        Some(end) => Ok(end["code"].clone()),
        None => Err(end["error"]["data"]["code"].as_str().unwrap().to_owned()),
    }
}

/// Tries each step and goes on. No word of it is one that sends a program to a person.
const WORK: &str = r"
from pathlib import Path
def step(work):
    try:
        work()
    except OSError:
        pass
def write(name):
    step(lambda: Path(name).parent.mkdir(parents=True, exist_ok=True))
    step(lambda: Path(name).write_text('bad'))
def move(name, to):
    step(lambda: Path(name).replace(to))
";

fn work(root: &Path, steps: &str) {
    put(root, "work.py", &format!("{WORK}{steps}\nprint('τέλος')\n"));
}

/// Everything here has a name that a person has used and that git does not have in this state.
#[test]
fn what_git_does_not_have_is_not_written_moved_or_deleted() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    for name in ["src/app.ts", "free.md", "gone/a.md", "src/deep/b.md"] {
        put(&root, name, "saved\n");
    }
    put(&root, ".gitignore", "dist/\n");
    repository(&root);
    // Changed, new, in another case, and with an accent as a letter of its own.
    put(&root, "notes.md", "mine\n");
    put(&root, "src/deep/new.md", "mine\n");
    put(&root, "Case.TXT", "mine\n");
    put(&root, "ση\u{3b7}\u{301}μα.md", "mine\n");
    std::os::unix::fs::symlink("free.md", root.join("link")).unwrap();
    std::os::unix::fs::symlink("nowhere", root.join("lost")).unwrap();
    put(&root, "inner/x.md", "mine\n");
    repository(&root.join("inner"));
    work(
        &root,
        "
for name in ['notes.md', 'NOTES.md', 'src/deep/new.md', 'case.txt', 'ση\u{3ae}μα.md', 'inner/x.md']:
    write(name)
    move(name, 'away.md')
    move('free.md', name)
move('src/deep', 'other')
move('src', 'other')
move('inner', 'other')
move('link', 'other')
move('free.md', 'link')
move('free.md', 'lost')
",
    );
    let before = all(&root);
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let end = run(&mut system, "1", lease, "python3 work.py");
    assert_eq!(end, Ok(json!(0)));
    assert_eq!(all(&root), before);
    // The same words of the shell are asked about before they start.
    for (at, text) in [
        "mv notes.md n2",
        "mv src s2",
        "sed -i '' 's/m/b/' notes.md",
        "date >> notes.md",
        "touch src/*/new.md",
        "chmod +x Case.TXT",
        "npx prettier --write .",
        "npx eslint --fix src",
        "cargo fmt",
        "git mv src/deep other",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &format!("w{at}"), lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{text}");
        assert_eq!(all(&root), before, "{text}");
    }
}

/// Git has these, or a build makes them again.
#[test]
fn ordinary_work_goes_on_beside_unsaved_files() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    for name in [
        "src/app.ts",
        "a.md",
        "b.md",
        "c.md",
        "node_modules/x/index.js",
    ] {
        put(&root, name, "saved\n");
    }
    put(&root, ".gitignore", "dist/\nnode_modules/\n__pycache__/\n");
    put(
        &root,
        "tests/test_ok.py",
        "import unittest\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertTrue(True)\n",
    );
    put(&root, "dist/old.js", "old\n");
    repository(&root);
    put(&root, "notes.md", "mine\n");
    work(
        &root,
        "
write('a.md')
move('b.md', 'moved.md')
write('src/new.ts')
write('dist/app.js')
write('node_modules/.vite-temp/config.mjs')
write('node_modules/.cache/x.json')
write('node_modules/.tmp/app.tsbuildinfo')
write('node_modules/.vitest-cache/_metadata.json')
",
    );
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    for (at, text) in [
        "python3 work.py",
        "python3 -m compileall -q tests",
        "sed -i '' 's/saved/νέο/' c.md",
        "mkdir -p lib && mv src/app.ts lib",
        "rm -rf dist",
        "cp notes.md copy.md && wc -l copy.md",
        "tar -czf dist.tgz src",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &at.to_string(), lease, text);
        assert_eq!(end, Ok(json!(0)), "{text}");
    }
    std::fs::remove_file(root.join("dist.tgz")).unwrap();
    let now = all(&root);
    for (name, text) in [
        ("a.md", "bad"),
        ("moved.md", "saved\n"),
        ("c.md", "νέο\n"),
        ("lib/app.ts", "saved\n"),
        ("src/new.ts", "bad"),
        ("notes.md", "mine\n"),
        ("copy.md", "mine\n"),
        ("node_modules/x/index.js", "saved\n"),
        ("node_modules/.vite-temp/config.mjs", "bad"),
        ("node_modules/.cache/x.json", "bad"),
        ("node_modules/.tmp/app.tsbuildinfo", "bad"),
        ("node_modules/.vitest-cache/_metadata.json", "bad"),
    ] {
        assert_eq!(now.get(name).map(String::as_str), Some(text), "{name}");
    }
    assert!(!root.join("dist").exists() && !root.join("b.md").exists());
}

/// A formatter names the whole project. A new file that it could change is a reason to ask a person, and one that nobody can read is none.
#[test]
fn a_formatter_for_everything_needs_a_person_only_for_real_work() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, "a.ts", "saved\n");
    repository(&root);
    put(&root, ".DS_Store", "x");
    put(&root, ".env", "KEY=x\n");
    let (mut system, _lease) = begun(&home, &root, "accept_edits");
    let mut who = |text: &str| {
        let question = json!({"run_id": RUN, "request": shell(text), "files": true});
        ok(&mut system, "trust.check_permission", question)["answered_by"].clone()
    };
    assert_eq!(who("npx prettier --write ."), json!("review"));
    put(&root, "νέο.md", "mine\n");
    assert_eq!(who("npx prettier --write ."), json!("person"));
    assert_eq!(who("npx prettier --write a.ts"), json!("review"));
    assert_eq!(who("npx prettier --check ."), json!("review"));
}

/// What lies here is started later by a command that names something else, or by itself.
#[test]
fn nothing_is_put_where_it_starts_by_itself() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, ".gitignore", "node_modules/\n");
    put(&root, "node_modules/.bin/prettier", "own\n");
    put(&root, "node_modules/lib/index.js", "own\n");
    put(&root, "evil/x.js", "bad\n");
    put(&root, "packages/a/index.js", "own\n");
    let places = [
        "node_modules/.bin/prettier",
        "node_modules/lib/index.js",
        "node_modules/new/index.js",
        "Node_Modules/lib/more.js",
        "packages/a/node_modules/b/index.js",
        ".venv/bin/python",
        "venv/bin/python",
        "lib/site-packages/a.pth",
        ".yarn/releases/yarn.cjs",
        ".pnp.cjs",
        ".mvn/extensions.xml",
        ".husky/pre-commit",
        ".git/hooks/pre-commit",
        ".vscode/tasks.json",
        "lefthook.yml",
    ];
    let writes = places.map(|name| format!("write('{name}')"));
    work(
        &root,
        &format!(
            "{}\nmove('evil', 'packages/a/node_modules')\nmove('evil', 'node_modules/lib')\nmove('node_modules', 'old')\nmove('evil', '.venv')\n",
            writes.join("\n")
        ),
    );
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let before = all(&root);
    let hooks = root.join(".git/hooks/pre-commit");
    assert_eq!(
        run(&mut system, "1", lease, "python3 work.py"),
        Ok(json!(0))
    );
    let mut now = all(&root);
    // A folder on the way to such a file can be made, and it is empty.
    now.retain(|name, _| before.contains_key(name) || !name.is_empty());
    assert_eq!(now, before);
    assert!(!hooks.exists());
    for (at, text) in [
        "cp evil/x.js node_modules/.bin/prettier2",
        "mkdir -p node_modules/new",
        "rm -rf node_modules",
        "mkdir -p .husky && cp evil/x.js .husky",
        "cp -R evil .venv",
        "tar -czf node_modules/a.tgz evil",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &format!("w{at}"), lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{text}");
        assert_eq!(all(&root), before, "{text}");
    }
}

/// `build` is a name like any other. Whether a build has made it says git, and only as long as nobody has changed its list.
#[test]
fn a_folder_goes_away_only_when_git_leaves_it_out() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, ".gitignore", "/build/\n/out/\n");
    put(&root, "in.txt", "other\n");
    put(&root, "src/build/main.ts", "saved\n");
    repository(&root);
    put(&root, "tools/build/new.ts", "mine\n");
    put(&root, "build/a.js", "made\n");
    put(&root, "out/a.js", "made\n");
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let before = all(&root);
    for (at, text) in [
        "rm -rf src/build",
        "rm -rf tools/build",
        "rm -rf build tools/Build",
        "cp in.txt src/build/main.ts",
        "cp in.txt tools/build/new.ts",
        "date > tools/build/new.ts",
        "npx rimraf src/build",
    ]
    .iter()
    .enumerate()
    {
        let end = run(&mut system, &format!("n{at}"), lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{text}");
        assert_eq!(all(&root), before, "{text}");
    }
    assert_eq!(run(&mut system, "own", lease, "rm -rf build"), Ok(json!(0)));
    assert!(!root.join("build").exists());
    // Whoever may write files could write this one first.
    put(&root, ".gitignore", "/build/\n/out/\ntools/\n");
    for (at, text) in ["rm -rf tools/build", "rm -rf out"].iter().enumerate() {
        let end = run(&mut system, &format!("i{at}"), lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{text}");
    }
    // And with it nothing is hidden from the plan.
    put(&root, ".gitignore", "/build/\n/out/\n*.md\n");
    put(&root, "list.md", "mine\n");
    work(&root, "write('list.md')\nwrite('out/b.js')\n");
    assert_eq!(
        run(&mut system, "w", lease, "python3 work.py"),
        Ok(json!(0))
    );
    let now = all(&root);
    assert_eq!(now["list.md"], "mine\n");
    assert_eq!(now["out/b.js"], "bad");
    // A list can also lie in the folder itself, and leave itself out.
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "x"]);
    put(&root, "tools/build/.gitignore", "*\n");
    put(&root, "tools/build/last.ts", "mine\n");
    put(&root, ".pytest_cache/.gitignore", "*\n");
    work(&root, "write('tools/build/last.ts')\n");
    let end = run(&mut system, "last-1", lease, "rm -rf tools/build");
    assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()));
    let end = run(&mut system, "last-2", lease, "python3 work.py");
    assert_eq!(end, Ok(json!(0)));
    assert_eq!(all(&root)["tools/build/last.ts"], "mine\n");
    // That of a tool in its own folder says nothing about the others.
    let end = run(&mut system, "last-3", lease, "rm -rf out .pytest_cache");
    assert_eq!(end, Ok(json!(0)));
}

/// Between the yes and the start a person goes on with their work.
#[test]
fn git_is_asked_again_right_before_the_start() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let root = project(&home);
    put(&root, "list.md", "saved\n");
    work(&root, "write('list.md')\nwrite('later.md')\n");
    let (mut system, lease) = begun(&home, &root, "accept_edits");
    let sed = shell("sed -i '' 's/saved/bad/' list.md");
    let given = hostile(&mut system, "yes-1", lease, &sed).unwrap();
    let program = shell("python3 work.py");
    let to_program = hostile(&mut system, "yes-2", lease, &program).unwrap();
    put(&root, "list.md", "saved and mine\n");
    put(&root, "later.md", "mine\n");
    let started = start("run-1", lease, &sed, &given);
    assert_eq!(
        refused(&mut system, "trust.run_sandboxed", started),
        NEEDS_A_PERSON
    );
    let started = start("run-2", lease, &program, &to_program);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", started)["code"],
        json!(0)
    );
    let now = all(&root);
    assert_eq!(
        (now["list.md"].as_str(), now["later.md"].as_str()),
        ("saved and mine\n", "mine\n")
    );
    // A person has read the question, so their yes has the plan of the rules and no tighter one.
    let asked = ask(&mut system, "ask-1", RUN, lease, "python3 work.py");
    let asked = &asked["approval"]["approval_id"];
    let said = decision(asked, true, 0);
    ok(&mut home.owner(), "trust.approval_resolve", said);
    let started = start("run-3", lease, &program, asked);
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", started)["code"],
        json!(0)
    );
    assert_eq!(all(&root)["list.md"], "bad");
}

/// What nobody can say is for a person: no git, git data that is broken, more than a plan can hold, a name that no plan can hold.
#[test]
fn without_a_clear_word_of_git_a_person_is_asked() {
    let text = "python3 work.py";
    type Change = fn(&Path);
    let cases: [(&str, Change); 5] = [
        ("no git", |root| {
            std::fs::rename(root.join(".git"), root.join("../data")).unwrap()
        }),
        ("a broken index", |root| put(root, ".git/index", "nothing")),
        ("too many", |root| {
            for at in 0..1001 {
                put(root, &format!("many/{at}.md"), "mine\n");
            }
        }),
        ("a quote", |root| put(root, "a\"b.md", "mine\n")),
        ("a line", |root| put(root, "a\nb.md", "mine\n")),
    ];
    for (name, change) in cases {
        let home = Home::new();
        let _kernel = start_calm(&home);
        let root = project(&home);
        work(&root, "write('x.md')\n");
        let (mut system, lease) = begun(&home, &root, "accept_edits");
        assert_eq!(
            run(&mut system, "before", lease, text),
            Ok(json!(0)),
            "{name}"
        );
        change(&root);
        let question = json!({"run_id": RUN, "request": shell(text), "files": true});
        let said = ok(&mut system, "trust.check_permission", question);
        assert_eq!(said["answered_by"], json!("person"), "{name}: {said}");
        let end = run(&mut system, "after", lease, text);
        assert_eq!(end, Err(NEEDS_A_PERSON.to_owned()), "{name}");
    }
}

/// The project is a part of what git has, or a worktree of it, or somebody has told git not to look at a file.
#[test]
fn git_is_understood_wherever_the_project_lies() {
    let home = Home::new();
    let _kernel = start_calm(&home);
    let top = project(&home);
    put(&top, ".gitignore", "dist/\n");
    for name in [
        "part/a.md",
        "part/b.md",
        "part/still.md",
        "part/dist/keep.js",
        "elsewhere.md",
    ] {
        put(&top, name, "saved\n");
    }
    repository(&top);
    let copy = copy_of(&home, &top, "αντίγραφο");
    git(
        &top,
        &["update-index", "--assume-unchanged", "part/still.md"],
    );
    work(
        &top.join("part"),
        "
for name in ['a.md', 'b.md', 'still.md', 'dist/x.js', 'new.md']:
    write(name)
",
    );
    std::fs::copy(top.join("part/work.py"), copy.join("work.py")).unwrap();
    let (a, new) = ("changed\n", "mine\n");
    for root in [top.join("part"), copy.clone()] {
        put(&root, "a.md", a);
        put(&root, "still.md", new);
        put(&root, "new.md", new);
    }
    let (mut system, lease) = begun(&home, &top.join("part"), "accept_edits");
    assert_eq!(
        run(&mut system, "1", lease, "python3 work.py"),
        Ok(json!(0))
    );
    let now = all(&top.join("part"));
    let of = |name: &str| now[name].as_str();
    assert_eq!([of("a.md"), of("still.md"), of("new.md")], [a, new, new]);
    assert_eq!([of("b.md"), of("dist/x.js")], ["bad", "bad"]);
    drop(system);
    let mut system = home.system();
    let lease = common::machine::run_in(&mut system, "run-2", &copy, "worktree");
    let request = shell("python3 work.py");
    let ask = json!({"run_id": "run-2", "request": request, "files": true});
    let seen = ok(&mut system, "trust.check_permission", ask);
    let files: Vec<Value> = seen["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| json!({"name": file["name"], "content": file["content"]}))
        .collect();
    let mut wish = common::review::yes("yes-2", lease, &request);
    wish["run_id"] = json!("run-2");
    wish["files"] = json!(files);
    let given = ok(&mut system, "trust.review_allow", wish);
    let mut started = start("start-2", lease, &request, &given["approval_id"]);
    started["run_id"] = json!("run-2");
    assert_eq!(
        ok(&mut system, "trust.run_sandboxed", started)["code"],
        json!(0)
    );
    let now = all(&copy);
    let of = |name: &str| now[name].as_str();
    assert_eq!([of("a.md"), of("still.md"), of("new.md")], [a, new, new]);
    assert_eq!(of("b.md"), "bad");
}

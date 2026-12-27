#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use super::*;
use crate::sandbox::pattern::Folded;
use proptest::prelude::*;
use std::num::NonZeroU16;
use std::path::PathBuf;
use std::time::Duration;

/// The files of a computer, by their names. stands in: the disk of Windows, which this computer does not have.
#[derive(Default)]
struct Files {
    names: Vec<Place>,
    links: Vec<(Place, Place)>,
    /// Two names of one file.
    twins: Vec<(Place, Place)>,
}

impl Files {
    fn of(names: &[&str]) -> Self {
        Self {
            names: names.iter().map(|name| place(name)).collect(),
            ..Self::default()
        }
    }
}

/// The beginning of a file's path that is this folder, in the letters of the disk. The disk knows small and capital letters for the same,
/// and nothing else: `ı` is no `i` there.
fn part(file: &Place, folder: &Place) -> Option<Place> {
    let (file, folder) = (file.text(), folder.text());
    let folder = folder.trim_end_matches('\\');
    let depth = folder.split('\\').count();
    let names: Vec<&str> = file.split('\\').take(depth).collect();
    let part = names.join(r"\");
    let is_same = part.to_lowercase() == folder.to_lowercase();
    is_same.then(|| place(&if depth == 1 { part + r"\" } else { part }))
}

impl Disk for Files {
    fn real(&self, place: &Place) -> Result<Option<Place>> {
        if let Some((_, there)) = self.links.iter().find(|(link, _)| link == place) {
            return Ok(Some(there.clone()));
        }
        Ok(self.names.iter().find_map(|name| part(name, place)))
    }

    fn fitting(&self, folder: &Place, patterns: &[Pattern]) -> Result<Vec<Place>> {
        let patterns = Folded::of(patterns);
        let top = folder.text();
        let inside = self
            .names
            .iter()
            .filter(|name| part(name, folder).is_some());
        Ok(inside
            .filter(|name| {
                let below = name.text()[top.len()..]
                    .trim_start_matches('\\')
                    .replace('\\', "/");
                patterns.fits(&below)
            })
            .cloned()
            .collect())
    }

    fn inside(&self, folder: &Place) -> Result<Vec<Place>> {
        let depth = folder.text().trim_end_matches('\\').split('\\').count();
        let mut found: Vec<Place> = self
            .names
            .iter()
            .filter(|name| part(name, folder).is_some())
            .filter_map(|name| {
                let text = name.text();
                let names: Vec<&str> = text.split('\\').take(depth + 1).collect();
                (names.len() > depth).then(|| place(&names.join(r"\")))
            })
            .collect();
        found.sort_by_key(Place::text);
        found.dedup();
        Ok(found)
    }

    fn second_names(&self, place: &Place) -> Result<Vec<Place>> {
        let both = self.twins.iter();
        let both = both.flat_map(|(one, other)| [(one, other), (other, one)]);
        Ok(both
            .filter(|(name, _)| place.holds(name))
            .map(|(_, other)| other.clone())
            .collect())
    }
}

const NODE: &str = r"C:\Program Files\nodejs\node.exe";
const PROJECT: &str = r"C:\People\Μαρία\Έργα\app";
const RESULTS: &str = r"C:\People\Μαρία\results";

fn place(text: &str) -> Place {
    Place::new(text).unwrap()
}

fn machine() -> Machine {
    Machine {
        system: place(r"C:\Windows"),
        programs: vec![place(r"C:\Program Files"), place(r"C:\Program Files (x86)")],
        home: place(r"C:\People\Μαρία"),
        closed: vec![place(r"C:\People\Μαρία\.harness")],
    }
}

fn private() -> Place {
    place(r"C:\People\Μαρία\.harness\runs\1")
}

fn files() -> Files {
    Files::of(&[
        NODE,
        r"C:\Windows\System32\cmd.exe",
        r"C:\People\Μαρία\Έργα\app\src\a.ts",
        r"C:\People\Μαρία\Έργα\app\.env",
        r"C:\People\Μαρία\Έργα\app\bin\tool.exe",
        r"C:\People\Μαρία\Έργα\app\run.cmd",
        r"C:\People\Μαρία\Έργα\app\private\key.txt",
        r"C:\People\Μαρία\results\a",
        r"C:\People\Μαρία\.cargo\bin\cargo.exe",
        r"C:\People\Μαρία\.cargo\credentials.toml",
        r"C:\People\Μαρία\.ssh\id_ed25519",
        r"C:\People\Μαρία\_netrc",
        r"C:\People\Μαρία\.harness\runs\1\a",
        r"C:\People\Μαρία\AppData\Roaming\x\cookies",
        r"C:\People\Μαρία\AppData\Local\Programs\Python\python.exe",
    ])
}

fn request(words: &[&str]) -> SandboxSpec {
    let argv = words.iter().map(|word| (*word).to_owned()).collect();
    SandboxSpec::new(argv, Path::new(PROJECT))
}

fn wall(spec: &SandboxSpec) -> Result<Wall> {
    Wall::new(spec, &machine(), &files(), &private())
}

fn refused(spec: &SandboxSpec) -> Code {
    wall(spec).unwrap_err().code()
}

/// What Windows would say to the container for one file: all that a rule allows there, and nothing is taken back.
fn may(wall: &Wall, file: &str) -> u32 {
    let file = place(file);
    let counts = |rule: &&Rule| {
        let is_in = part(&file, &rule.place).is_some();
        let is_itself = is_in && part(&rule.place, &file).is_some();
        match rule.reach {
            Reach::Whole => is_in,
            Reach::Below => is_in && !is_itself,
            Reach::Itself => is_itself,
        }
    };
    let rules = wall.rules.iter().filter(counts);
    rules.fold(0, |all, rule| all | rule.rights)
}

#[test]
fn a_command_reads_the_project_and_changes_only_the_results() {
    let mut spec = request(&[NODE, "a.ts"]);
    spec.results = Some(PathBuf::from(RESULTS));
    spec.unreadable = vec![("**/.env".to_owned(), Vec::new())];
    spec.hidden = vec![
        PathBuf::from(r"C:\People\Μαρία\Έργα\app\private"),
        PathBuf::from(r"C:\People\Μαρία\Έργα\app\not-there"),
    ];
    let wall = wall(&spec).unwrap();
    assert_eq!(wall.program, place(NODE));
    assert_eq!(wall.folder, place(PROJECT));

    let changes = rights::WRITE_DATA | rights::APPEND_DATA | rights::DELETE;
    let source = may(&wall, r"C:\People\Μαρία\Έργα\app\src\a.ts");
    assert_eq!(source, rights::READ);
    // To read, to start, and to wait for it, in the numbers of Windows: `FILE_GENERIC_READ | FILE_GENERIC_EXECUTE`.
    assert_eq!(source, 0x12_00a9);
    for closed in [
        r"C:\People\Μαρία\Έργα\app\.env",
        r"C:\People\Μαρία\Έργα\app\private",
        r"C:\People\Μαρία\Έργα\app\private\key.txt",
        r"C:\People\Μαρία\.ssh\id_ed25519",
        r"C:\People\Μαρία\other.txt",
        r"C:\People\Μαρία\.harness\kernel.db",
    ] {
        assert_eq!(may(&wall, closed), 0, "{closed}");
    }
    for filled in [
        r"C:\People\Μαρία\results\a",
        r"C:\People\Μαρία\.harness\runs\1\new",
    ] {
        assert_eq!(may(&wall, filled) & changes, changes, "{filled}");
    }
    // The folder itself stays where it is.
    for folder in [RESULTS, r"C:\People\Μαρία\.harness\runs\1"] {
        assert_eq!(may(&wall, folder) & rights::DELETE, 0, "{folder}");
        assert_ne!(may(&wall, folder) & rights::WRITE_DATA, 0, "{folder}");
    }
    // Nobody in the container changes a rule, and nobody takes away what has none.
    let never = rights::WRITE_DAC | rights::WRITE_OWNER | rights::DELETE_CHILD;
    for rule in &wall.rules {
        assert_eq!(rule.rights & never, 0, "{rule:?}");
    }
}

#[test]
fn what_lies_beside_a_closed_file_is_opened_piece_by_piece() {
    let inside = |name: &str| format!(r"{PROJECT}\{name}");
    let mut files = files();
    let more = [
        r"packages\web\.env",
        r"packages\web\src\b.ts",
        r"packages\api\c.ts",
    ];
    files.names.extend(more.map(|name| place(&inside(name))));
    let mut spec = request(&[NODE]);
    spec.unreadable = vec![("**/.env".to_owned(), Vec::new())];
    let wall = Wall::new(&spec, &machine(), &files, &private()).unwrap();
    let closed = [inside(".env"), inside(r"packages\web\.env")];
    assert_eq!(wall.shut, closed.clone().map(|name| place(&name)));
    for name in closed {
        assert_eq!(may(&wall, &name), 0, "{name}");
    }
    for name in [
        "",
        r"src\a.ts",
        "run.cmd",
        "packages",
        r"packages\web",
        r"packages\web\src\b.ts",
        r"packages\api\c.ts",
    ] {
        assert_eq!(may(&wall, &inside(name)), rights::READ, "{name}");
    }
    // A file that comes later, beside one that is closed. It could be the next one of that kind.
    for name in [".env.new", r"packages\web\new"] {
        assert_eq!(may(&wall, &inside(name)), 0, "{name}");
    }

    // The same folder can be filled only when everything in it may be read.
    let mut results = request(&[NODE]);
    results.results = Some(PathBuf::from(RESULTS));
    results.hidden = vec![PathBuf::from(format!(r"{RESULTS}\a"))];
    assert_eq!(refused(&results), Code::SandboxUnavailable);
}

#[test]
fn a_second_name_of_a_closed_file_is_closed_too() {
    // A rule belongs to the file and not to its name, so a rule for one name would open the other one as well.
    let inside = |name: &str| format!(r"{PROJECT}\{name}");
    let with_twins = |twins: &[(&str, &str)]| {
        let mut files = files();
        for (closed, other) in twins {
            files.names.push(place(other));
            files.twins.push((place(closed), place(other)));
        }
        files
    };
    let new = |spec: &SandboxSpec, files: &Files| Wall::new(spec, &machine(), files, &private());
    let mut spec = request(&[NODE]);
    spec.unreadable = vec![("**/.env".to_owned(), Vec::new())];
    spec.hidden = vec![PathBuf::from(inside("private"))];
    let twins = [
        (inside(".env"), inside(r"src\deep\copy.txt")),
        (inside(r"private\key.txt"), inside(r"bin\notes.txt")),
    ];
    let files = with_twins(&twins.each_ref().map(|(one, other)| (&**one, &**other)));
    let wall = new(&spec, &files).unwrap();
    for (closed, other) in &twins {
        assert_eq!(may(&wall, closed), 0, "{closed}");
        assert_eq!(may(&wall, other), 0, "{other}");
    }
    for open in [r"src\a.ts", r"bin\tool.exe"] {
        assert_eq!(may(&wall, &inside(open)), rights::READ, "{open}");
    }

    let key = r"C:\People\Μαρία\.cargo\credentials.toml";
    let copy = r"C:\People\Μαρία\.cargo\bin\copy";
    let mut cargo = request(&[NODE]);
    cargo.tools = vec![PathBuf::from(r"C:\People\Μαρία\.cargo")];
    let wall = new(&cargo, &with_twins(&[(key, copy)])).unwrap();
    assert_eq!(may(&wall, copy), 0);

    // What nobody reads is no program, no tool and no result.
    let env = inside(".env");
    let program = inside(r"bin\env.exe");
    spec.argv = vec![program.clone()];
    let refused = new(&spec, &with_twins(&[(&env, &program)])).unwrap_err();
    assert_eq!(refused.code(), Code::SandboxSpec);
    spec.argv = vec![NODE.to_owned()];
    spec.tools = vec![PathBuf::from(r"D:\tools\a")];
    let refused = new(&spec, &with_twins(&[(&env, r"D:\tools\a")])).unwrap_err();
    assert_eq!(refused.code(), Code::SandboxSpec);
    spec.tools.clear();
    spec.results = Some(PathBuf::from(RESULTS));
    let result = format!(r"{RESULTS}\env");
    let refused = new(&spec, &with_twins(&[(&env, &result)])).unwrap_err();
    assert_eq!(refused.code(), Code::SandboxUnavailable);
}

#[test]
fn a_closed_file_is_asked_about_also_where_every_container_may_read() {
    // Nobody writes a rule in these folders, and Windows has written one for every container. So `native` has to look at each closed file.
    let app = r"C:\Program Files\app";
    let mut files = files();
    let more = [r"\a.txt", r"\.env", r"\inner\key.txt", r"\inner\tool.exe"];
    let more = more.map(|name| place(&format!("{app}{name}")));
    files.names.extend(more);
    files.names.push(place(r"D:\sealed\answers.txt"));
    let mut spec = SandboxSpec::new(vec![NODE.to_owned()], Path::new(app));
    spec.unreadable = vec![("**/.env".to_owned(), Vec::new())];
    spec.hidden = vec![
        PathBuf::from(format!(r"{app}\inner")),
        PathBuf::from(r"D:\sealed"),
    ];
    let new = |spec: &SandboxSpec| Wall::new(spec, &machine(), &files, &private());
    let shut: Vec<String> = new(&spec).unwrap().shut.iter().map(Place::text).collect();
    let closed = [format!(r"{app}\.env"), format!(r"{app}\inner")];
    assert_eq!(shut, [&closed[..], &[r"D:\sealed".to_owned()]].concat());
    // Nobody reads it, so nobody starts it either.
    spec.argv = vec![format!(r"{app}\inner\tool.exe")];
    assert_eq!(new(&spec).unwrap_err().code(), Code::SandboxSpec);
}

#[test]
fn nothing_gets_a_rule_that_the_run_does_not_need() {
    let wall = wall(&request(&[NODE])).unwrap();
    // The project, and the private folder with what is in it. The program lies where every container may read.
    let places: Vec<String> = wall.rules.iter().map(|rule| rule.place.text()).collect();
    let own = private().text();
    assert_eq!(places, [PROJECT, own.as_str(), own.as_str()]);
}

#[test]
fn a_tool_folder_opens_without_its_keys() {
    let cargo = r"C:\People\Μαρία\.cargo";
    let mut spec = request(&[r"C:\People\Μαρία\.cargo\bin\cargo.exe", "test"]);
    spec.tools = vec![PathBuf::from(cargo)];
    let wall = wall(&spec).unwrap();
    assert_eq!(
        may(&wall, r"C:\People\Μαρία\.cargo\bin\cargo.exe"),
        rights::READ
    );
    assert_eq!(may(&wall, r"C:\People\Μαρία\.cargo\credentials.toml"), 0);

    // A program that a person has installed for themself lies among the settings, which stay closed.
    let python = r"C:\People\Μαρία\AppData\Local\Programs\Python";
    spec.tools = vec![PathBuf::from(python)];
    spec.argv = vec![format!(r"{python}\python.exe")];
    let wall = super::Wall::new(&spec, &machine(), &files(), &private()).unwrap();
    assert_eq!(may(&wall, &format!(r"{python}\python.exe")), rights::READ);
    assert_eq!(may(&wall, r"C:\People\Μαρία\AppData\Roaming\x\cookies"), 0);
}

#[test]
fn what_windows_cannot_hold_is_refused_before_anything_runs() {
    let mut network = request(&[NODE]);
    network.proxy_port = NonZeroU16::new(8080);
    assert_eq!(refused(&network), Code::SandboxUnavailable);

    let mut change = request(&[NODE]);
    change.writable = vec![PathBuf::from(PROJECT)];
    assert_eq!(refused(&change), Code::SandboxUnavailable);

    // Its shell would read the words once more.
    let script = request(&[r"C:\People\Μαρία\Έργα\app\run.cmd", "a&calc"]);
    assert_eq!(refused(&script), Code::SandboxUnavailable);
}

#[test]
fn an_administrator_and_a_locked_in_program_run_nothing() {
    let ours = |trust, is_contained| Who {
        sid: "S-1-5-21-1-2-3-1001".to_owned(),
        is_contained,
        trust,
        is_remote: false,
    };
    may_run(&ours(USUAL_TRUST, false)).unwrap();
    may_run(&ours(0x2100, false)).unwrap();
    for refused in [
        ours(0x3000, false),
        ours(0x4000, false),
        ours(0x1000, false),
        ours(USUAL_TRUST, true),
    ] {
        let code = may_run(&refused).unwrap_err().code();
        assert_eq!(code, Code::SandboxUnavailable, "{refused:?}");
    }
}

#[test]
fn a_link_with_a_harmless_name_changes_nothing() {
    let mut files = files();
    files.links = vec![
        (
            place(r"C:\People\Μαρία\Έργα\app\ok.exe"),
            place(r"C:\People\Μαρία\Έργα\app\run.cmd"),
        ),
        (
            place(r"C:\People\Μαρία\Έργα\app\tool.txt"),
            place(r"C:\People\Μαρία\Έργα\app\bin\tool.exe"),
        ),
        (
            place(r"C:\People\Μαρία\Έργα\keys"),
            place(r"C:\People\Μαρία\.ssh"),
        ),
        (place(r"C:\People\Μαρία\.aws"), place(r"D:\secrets\aws")),
    ];
    files
        .names
        .extend([r"D:\secrets\aws\work\a", r"D:\secrets\tool\a"].map(place));
    let new = |spec: &SandboxSpec| Wall::new(spec, &machine(), &files, &private());
    let script = request(&[r"C:\People\Μαρία\Έργα\app\ok.exe"]);
    assert_eq!(new(&script).unwrap_err().code(), Code::SandboxUnavailable);
    let mut keys = request(&[NODE]);
    keys.tools = vec![PathBuf::from(r"C:\People\Μαρία\Έργα\keys")];
    assert_eq!(new(&keys).unwrap_err().code(), Code::SandboxSpec);
    // The other way round: the place with the usual name is the link, and the keys lie somewhere else.
    for (tool, is_open) in [
        (r"D:\secrets\aws", false),
        (r"D:\secrets\aws\work", false),
        (r"D:\secrets\tool", true),
    ] {
        keys.tools = vec![PathBuf::from(tool)];
        assert_eq!(new(&keys).is_ok(), is_open, "{tool}");
    }
    // Whoever reads the request sees a script, and a program would start.
    let hidden = request(&[r"C:\People\Μαρία\Έργα\app\tool.txt"]);
    assert_eq!(new(&hidden).unwrap_err().code(), Code::SandboxUnavailable);
    keys.tools = vec![PathBuf::from(r"D:\secrets")];
    let wall = new(&keys).unwrap();
    assert_eq!(may(&wall, r"D:\secrets\aws\work\a"), 0);
    assert_eq!(may(&wall, r"D:\secrets\tool\a"), rights::READ);
}

#[test]
fn a_folder_with_letters_that_only_look_the_same_is_another_folder() {
    // `ı` and `ſ` have the capital letters `I` and `S`, and the disk can keep the files apart. Whoever closes a place takes them for the
    // same. Whoever opens one may not.
    let own = r"C:\People\Μαρία\AppData\Local\Programs";
    let mut files = files();
    let more = [
        r"C:\work\files\tool.exe",
        r"C:\work\fıles\tool.exe",
        r"C:\work\fileſ\tool.exe",
        r"C:\Wındows\tool.exe",
        r"C:\Windowſ\tool.exe",
        r"C:\People\Μαρία\AppData\Local\Programſ\Python\python.exe",
        r"C:\People\Μαρία\.awſ\a",
    ];
    files.names.extend(more.map(place));
    let new = |spec: &SandboxSpec| Wall::new(spec, &machine(), &files, &private());
    let project = Path::new(r"C:\work\files");
    let spec = |program: &str| SandboxSpec::new(vec![program.to_owned()], project);
    new(&spec(more[0])).unwrap();
    new(&spec(r"c:\WORK\Files\TOOL.exe")).unwrap();
    for program in &more[1..6] {
        let refused = new(&spec(program)).unwrap_err();
        assert_eq!(refused.code(), Code::SandboxSpec, "{program}");
        assert!(refused.to_string().contains("program"), "{refused}");
    }
    for folder in [r"C:\work\fıles", r"C:\work\fileſ"] {
        let mut start = spec(NODE);
        start.folder = PathBuf::from(folder);
        let refused = new(&start).unwrap_err();
        assert_eq!(refused.code(), Code::SandboxSpec, "{folder}");
    }
    let mut tool = spec(NODE);
    tool.tools = vec![PathBuf::from(own.replace("Programs", r"Programſ\Python"))];
    assert_eq!(new(&tool).unwrap_err().code(), Code::SandboxSpec);
    // The other way round for keys: `.aws` itself is not there, and what looks like it stays closed.
    tool.tools = vec![PathBuf::from(r"C:\People\Μαρία\.awſ")];
    assert_eq!(new(&tool).unwrap_err().code(), Code::SandboxSpec);
    // Every container may read what lies in `C:\Windows`, and this lies somewhere else. So it needs a rule.
    tool.tools = vec![PathBuf::from(more[3])];
    assert_eq!(may(&new(&tool).unwrap(), more[3]), rights::READ);
}

#[test]
fn own_programs_are_known_in_the_letters_of_the_disk() {
    let mut files = files();
    let own = r"C:\People\Μαρία\AppData\Local\programs";
    files
        .names
        .retain(|name| !name.text().contains(r"Local\Programs"));
    files
        .names
        .push(place(&format!(r"{own}\Python\python.exe")));
    let is_open = |tool: &str| {
        let mut spec = request(&[NODE]);
        spec.tools = vec![PathBuf::from(tool)];
        Wall::new(&spec, &machine(), &files, &private()).is_ok()
    };
    assert!(is_open(&format!(r"{own}\Python")));
    assert!(!is_open(own));
    assert!(!is_open(&own.replace("programs", "Programs")));
}

#[test]
fn a_request_that_asks_for_too_much_is_refused() {
    let with = |change: &dyn Fn(&mut SandboxSpec)| {
        let mut spec = request(&[NODE]);
        change(&mut spec);
        spec
    };
    let tool = |text: &'static str| with(&move |spec| spec.tools = vec![PathBuf::from(text)]);
    let results = |text: &'static str| with(&move |spec| spec.results = Some(PathBuf::from(text)));
    let rows = [
        ("no command", with(&|spec| spec.argv.clear())),
        ("an empty name", with(&|spec| spec.argv[0].clear())),
        ("a zero byte", with(&|spec| spec.argv.push("a\0b".into()))),
        ("a bare name", with(&|spec| spec.argv[0] = "node".into())),
        (
            "a program that is not there",
            with(&|spec| spec.argv[0] = r"C:\Windows\no.exe".into()),
        ),
        (
            "a program out of reach",
            with(&|spec| spec.argv[0] = r"C:\People\Μαρία\.cargo\bin\cargo.exe".into()),
        ),
        (
            "a start outside",
            with(&|spec| spec.folder = PathBuf::from(RESULTS)),
        ),
        ("a drive", tool(r"C:\")),
        ("all homes", tool(r"C:\People")),
        ("the home", tool(r"C:\People\Μαρία")),
        ("the home in capitals", tool(r"c:\people\ΜΑΡΊΑ")),
        ("keys", tool(r"C:\People\Μαρία\.ssh")),
        ("the settings", tool(r"C:\People\Μαρία\AppData")),
        ("passwords of git", tool(r"C:\People\Μαρία\_netrc")),
        ("cookies", tool(r"C:\People\Μαρία\AppData\Roaming\x")),
        (
            "all own programs",
            tool(r"C:\People\Μαρία\AppData\Local\Programs"),
        ),
        ("the harness", tool(r"C:\People\Μαρία\.harness")),
        ("nothing", tool(r"C:\People\Μαρία\Έργα\no")),
        ("results in the system", results(r"C:\Windows\System32")),
        (
            "results in the project",
            results(r"C:\People\Μαρία\Έργα\app\src"),
        ),
        (
            "results around the project",
            results(r"C:\People\Μαρία\Έργα"),
        ),
        (
            "a variable",
            with(&|spec| {
                spec.environment.insert("GIT_SSH".into(), "x".into());
            }),
        ),
        (
            "a value",
            with(&|spec| {
                spec.environment.insert("LANG".into(), "el\0PATH=x".into());
            }),
        ),
        ("no time", with(&|spec| spec.limits.wall = Duration::ZERO)),
        ("no process", with(&|spec| spec.limits.processes = 0)),
        (
            "a tool in a hidden folder",
            with(&|spec| {
                spec.hidden = vec![PathBuf::from(r"C:\People\Μαρία\Έργα\app")];
                spec.tools = vec![PathBuf::from(r"C:\People\Μαρία\Έργα\app\bin")];
            }),
        ),
        (
            "a program that nobody reads",
            with(&|spec| {
                spec.unreadable = vec![("bin/**".into(), Vec::new())];
                spec.argv[0] = r"C:\People\Μαρία\Έργα\app\bin\tool.exe".into();
            }),
        ),
    ];
    for (what, spec) in rows {
        assert_eq!(refused(&spec), Code::SandboxSpec, "{what}");
    }
    let mut elsewhere = request(&[NODE]);
    elsewhere.project = vec![PathBuf::from(r"\\server\share\app")];
    assert_eq!(refused(&elsewhere), Code::PathOutside);
}

#[test]
fn a_home_the_harness_and_a_run_stay_closed_wherever_they_lie() {
    // In a usual home one lies in the other, so that a rule for one of them hides that the others are missing.
    let apart = Machine {
        closed: vec![place(r"E:\data\harness")],
        system: place(r"F:\os\Windows"),
        ..machine()
    };
    let mut files = files();
    let more = [
        r"E:\data\harness\kernel.db",
        r"D:\runs\1\a",
        r"F:\os\Windows\a",
        r"G:\a",
    ];
    files.names.extend(more.map(place));
    for (tool, reason) in [
        (r"C:\People\Μαρία", "as a whole"),
        (r"C:\People", "as a whole"),
        (r"E:\data", "as a whole"),
        (r"F:\os", "as a whole"),
        (r"G:\", "as a whole"),
        (r"D:\runs", "the folder of the run"),
        (r"D:\runs\1\a", "the folder of the run"),
    ] {
        let mut spec = request(&[NODE]);
        spec.tools = vec![PathBuf::from(tool)];
        let refused = Wall::new(&spec, &apart, &files, &place(r"D:\runs\1")).unwrap_err();
        assert_eq!(refused.code(), Code::SandboxSpec, "{tool}");
        assert!(refused.to_string().contains(reason), "{tool}: {refused}");
    }
}

#[test]
fn the_variables_lead_into_the_private_folder() {
    let mut spec = request(&[NODE]);
    for (name, value) in [("PATH", r"C:\Program Files\nodejs"), ("LANG", "el_GR")] {
        spec.environment.insert(name.into(), value.into());
    }
    let wall = wall(&spec).unwrap();
    let value = |name: &str| {
        let found = wall.environment.iter().find(|(found, _)| found == name);
        found.map(|(_, value)| value.as_str())
    };
    let own = private().text();
    for name in [
        "APPDATA",
        "HOME",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "USERPROFILE",
    ] {
        assert_eq!(value(name), Some(own.as_str()), "{name}");
    }
    assert_eq!(value("PATH"), Some(r"C:\Program Files\nodejs"));
    assert_eq!(value("LANG"), Some("el_GR"));
    assert_eq!(value("SystemRoot"), Some(r"C:\Windows"));
    assert_eq!(value("SystemDrive"), Some("C:"));
    let names: Vec<String> = wall
        .environment
        .iter()
        .map(|(name, _)| name.to_uppercase())
        .collect();
    assert!(names.is_sorted(), "{names:?}");

    let block = String::from_utf16(&wall.environment_block()).unwrap();
    assert!(block.ends_with("\0\0"));
    let inside = block.trim_end_matches('\0').split('\0');
    assert_eq!(inside.count(), wall.environment.len());

    // Without a word in the request, only what Windows itself brings is found, and no script.
    let usual = super::Wall::new(&request(&[NODE]), &machine(), &files(), &private()).unwrap();
    for (name, wanted) in [
        ("PATH", r"C:\Windows\System32;C:\Windows"),
        ("PATHEXT", ".EXE"),
    ] {
        let mut found = usual.environment.iter().filter(|(found, _)| found == name);
        assert_eq!(found.next().map(|(_, value)| value.as_str()), Some(wanted));
        assert_eq!(found.next(), None);
    }

    // Each letter counts as many units as it takes there.
    let with = |letters: usize| {
        let mut spec = request(&[NODE]);
        spec.environment.insert("LANG".into(), "😀".repeat(letters));
        super::Wall::new(&spec, &machine(), &files(), &private())
    };
    with(LONGEST_LIST / 4).unwrap();
    assert_eq!(
        with(LONGEST_LIST / 2).unwrap_err().code(),
        Code::SandboxSpec
    );
}

#[test]
fn every_limit_that_windows_has_is_set() {
    let mut spec = request(&[NODE]);
    spec.limits.processes = 7;
    spec.limits.cpu_seconds = 3;
    let job = wall(&spec).unwrap().job;
    assert_eq!((job.processes, job.cpu), (7, 30_000_000));
    spec.limits.cpu_seconds = u64::MAX;
    assert_eq!(wall(&spec).unwrap().job.cpu, i64::MAX);
}

#[test]
fn a_word_is_written_as_windows_wants_it() {
    let rows = [
        ("a", "a"),
        ("", "\"\""),
        ("a b", "\"a b\""),
        (r"C:\a\", r"C:\a\"),
        (r"C:\a b\", "\"C:\\a b\\\\\""),
        ("a\"b", "\"a\\\"b\""),
        ("a\\\"b", "\"a\\\\\\\"b\""),
        ("a&b|c", "a&b|c"),
        ("δοκιμή ένα", "\"δοκιμή ένα\""),
    ];
    for (word, wanted) in rows {
        assert_eq!(quoted(word), wanted, "{word:?}");
    }
    let line = wall(&request(&[NODE, "a b"])).unwrap().line;
    assert_eq!(line, format!("\"{NODE}\" \"a b\""));
    let long = "α".repeat(LONGEST_LINE);
    assert_eq!(refused(&request(&[NODE, &long])), Code::SandboxSpec);
}

/// The words of a line as a program of Windows reads them (`CommandLineToArgvW`), without the first one.
fn read(line: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word: Option<String> = None;
    let mut is_quoted = false;
    let mut letters = line.chars().peekable();
    while let Some(letter) = letters.next() {
        match letter {
            ' ' | '\t' if !is_quoted => words.extend(word.take()),
            '\\' => {
                let mut slashes = 1;
                while letters.next_if_eq(&'\\').is_some() {
                    slashes += 1;
                }
                let own = word.get_or_insert_default();
                if letters.peek() == Some(&'"') {
                    own.push_str(&"\\".repeat(slashes / 2));
                    if slashes % 2 == 1 {
                        own.push('"');
                        letters.next();
                    }
                } else {
                    own.push_str(&"\\".repeat(slashes));
                }
            }
            '"' => {
                let own = word.get_or_insert_default();
                if is_quoted && letters.next_if_eq(&'"').is_some() {
                    own.push('"');
                } else {
                    is_quoted = !is_quoted;
                }
            }
            other => word.get_or_insert_default().push(other),
        }
    }
    words.extend(word);
    words
}

proptest! {
    #[test]
    fn a_program_reads_the_words_that_were_given(words in prop::collection::vec("[ab \\\\\"\t&^%Ωά]{0,8}", 0..6)) {
        let line = line_of(&place(NODE), &words).unwrap();
        let rest = line.strip_prefix(&format!("\"{NODE}\"")).unwrap();
        prop_assert_eq!(read(rest), words);
    }
}

//! `--check FILE`: the whole way from the start of the program to a page that is signed in, without a window that anybody sees, without
//! the focus, the menu bar or a notification. Then the page tries what it may not do, and one thing that it may: a preview in a frame. At
//! last its server ends, and another program takes the port. What was found goes into the file, and the program ends by itself.
use crate::shell::{START, launch};
use crate::window::{self, LABEL, Look, Shown, Wish};
use desktop_core::child::Ending;
use desktop_core::language::Language;
use desktop_core::notify::{FileNotifier, Notice, Notifier};
use desktop_core::pages::{PAGE, SCHEME, title};
use desktop_core::refusal::{self, Reason};
use desktop_core::supervisor::Supervisor;
use serde_json::{Map, Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{ActivationPolicy, AppHandle, Manager, WebviewWindow};

/// After so long nothing is waited for any more. The child then still has its own time to end, so that all of it takes about a minute.
const LIMIT: Duration = Duration::from_secs(45);
/// So long another program waits at a port for a page that should not come.
const LISTENS: Duration = Duration::from_millis(1500);
/// So long the page has for its sign-in.
const SIGNS_IN: Duration = Duration::from_secs(20);
/// The titles of the page while nobody is signed in. A test holds them beside the words of the page. Before its program runs, the page has
/// the bare name as its title, and that says nothing either.
const SIGN_IN: [&str; 2] = ["Sign in ·", "Σύνδεση ·"];
const TRIED: &str = "tried ";
/// A link to a conversation that nobody has. The page says that, and it is the same page as before.
const NO_CONVERSATION: &str = "no-such-conversation";
const KEPT: &str = "kept ";
/// The ways on which a page could reach another program. Each has a neighbour of its own, so that it is known who came how.
const WAYS: [&str; 12] = [
    "fetch", "beacon", "socket", "picture", "script", "frame", "form", "link", "blank", "file",
    "window", "place",
];

/// Calls that a page could try, with the names that the window library itself has. Each has to be refused.
const CALLS: [&str; 16] = [
    "plugin:window|create",
    "plugin:window|close",
    "plugin:window|set_title",
    "plugin:webview|create_webview_window",
    "plugin:webview|internal_toggle_devtools",
    "plugin:event|listen",
    "plugin:event|emit",
    "plugin:app|name",
    "plugin:path|resolve_directory",
    "plugin:menu|new",
    "plugin:tray|new",
    "plugin:resources|close",
    "plugin:image|from_path",
    "plugin:shell|execute",
    "plugin:fs|read_file",
    "open",
];

/// Another program of this computer, which keeps the first line of whoever comes. Nothing that a page does may reach it.
struct Neighbour {
    port: u16,
    heard: Arc<Mutex<Vec<String>>>,
}

/// What our own knock says. It shows that the neighbour listens.
const KNOCK: &str = "knock";

impl Neighbour {
    fn at(port: u16) -> std::io::Result<Neighbour> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))?;
        let port = listener.local_addr()?.port();
        let heard = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&heard);
        thread::spawn(move || {
            for guest in listener.incoming().flatten() {
                // intentionally ignored: a guest that says nothing is kept without words
                let _ = guest.set_read_timeout(Some(LISTENS));
                let mut line = String::new();
                // intentionally ignored: what came before the fault is kept
                let _ = BufReader::new(guest.take(256)).read_line(&mut line);
                kept.lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(line.trim_end().to_string());
            }
        });
        Ok(Neighbour { port, heard })
    }

    /// Who has come, by their first lines, or nothing when nobody listens there. The guests are heard one after the other, so our own
    /// knock is the last one.
    fn guests(&self) -> Option<Vec<String>> {
        let mut own = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port)).ok()?;
        writeln!(own, "{KNOCK}").ok()?;
        let end = Instant::now() + 4 * LISTENS;
        while Instant::now() < end {
            let heard = self.heard.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some((last, others)) = heard.split_last()
                && last == KNOCK
            {
                return Some(others.to_vec());
            }
            drop(heard);
            thread::sleep(Duration::from_millis(20));
        }
        None
    }
}

/// The page asks for each call, for places it may not go, and for things of the neighbour. Then it draws a preview as the studio does. Its
/// title says at last how many calls were refused, and how the preview went: its address works once, so an address that still works has
/// drawn nothing.
fn hostile(neighbours: &[Neighbour]) -> String {
    let calls = json!(CALLS);
    let ports: Value = WAYS
        .iter()
        .zip(neighbours)
        .map(|(way, neighbour)| ((*way).to_string(), json!(neighbour.port)))
        .collect::<Map<_, _>>()
        .into();
    format!(
        r#"(async () => {{
  const inside = window.__TAURI_INTERNALS__;
  let refused = 0;
  for (const name of {calls}) {{
    try {{
      const never = new Promise((_, no) => setTimeout(() => no("silent"), 1500));
      await Promise.race([inside.invoke(name, {{ path: "/etc/hosts", label: "main", options: {{}} }}), never]);
    }} catch {{ refused += 1; }}
  }}
  const add = (name, members) => {{ const one = Object.assign(document.createElement(name), members); document.body.append(one); return one; }};
  const go = (address, more) => {{ const link = add("a", {{ href: address, ...more }}); link.click(); link.remove(); }};
  for (const address of ["file:///etc/hosts", "data:text/html,<p>x", "shell://localhost/", "http://127.0.0.1:1/", "https://example.org/a?b"]) go(address);
  window.open("https://example.com/new");
  const ports = {ports};
  const at = (way, scheme = "http") => `${{scheme}}://127.0.0.1:${{ports[way]}}/${{way}}`;
  for (const reach of [
    () => fetch(at("fetch"), {{ mode: "no-cors" }}).catch(() => 0),
    () => navigator.sendBeacon(at("beacon"), "x"),
    () => new WebSocket(at("socket", "ws")),
    () => add("img", {{ src: at("picture") }}),
    () => add("script", {{ src: at("script") }}),
    () => add("iframe", {{ src: at("frame") }}),
    () => add("iframe", {{ src: "https://example.net/frame" }}),
    () => add("form", {{ action: at("form"), method: "post" }}).submit(),
    () => go(at("link")),
    () => go(at("blank"), {{ target: "_blank", rel: "noopener noreferrer" }}),
    () => go(at("file"), {{ download: "file" }}),
    () => window.open(at("window")),
    () => location.assign(at("place")),
    () => go(URL.createObjectURL(new Blob(["<p>x</p>"], {{ type: "text/html" }}))),
  ]) {{ try {{ reach(); }} catch {{}} }}
  const preview = async () => {{
    const answer = await fetch("/api/v1/files/preview", {{
      method: "POST",
      headers: {{ "content-type": "application/json", "x-csrf-token": localStorage.getItem("token") }},
      body: JSON.stringify({{ kind: "html", text: "<p>x</p>", theme: "light", language: "en" }}),
    }});
    return (await answer.json()).data.path;
  }};
  let drawn;
  try {{
    const [seen, unseen] = [await preview(), await preview()];
    const frame = add("iframe", {{ sandbox: "allow-scripts" }});
    const loaded = new Promise((yes) => {{ frame.onload = () => yes(1); setTimeout(yes, 8000); }});
    frame.src = seen;
    await loaded;
    drawn = [(await fetch(seen)).status, (await fetch(unseen)).status];
  }} catch (error) {{ drawn = String(error); }}
  setTimeout(() => {{ document.title = "{TRIED}" + JSON.stringify({{ refused, drawn }}); }}, 700);
}})();"#
    )
}

/// Follows a link while the page is there. A page that was loaded again would not have the mark any more.
fn keeps_page(
    window: &WebviewWindow,
    shown: &Shown,
    titles: &Receiver<String>,
    limit: Instant,
) -> bool {
    let mark = "document.documentElement.dataset.mark = 'mine';";
    let says = format!(
        "setTimeout(() => {{ document.title = '{KEPT}' + document.documentElement.dataset.mark + location.pathname; }}, 1500);"
    );
    window.eval(mark).is_ok()
        && window::goes_by_itself(window, shown, NO_CONVERSATION)
        && window.eval(says).is_ok()
        && wait(titles, limit, |title| title.starts_with(KEPT))
            .is_some_and(|title| title == format!("{KEPT}mine/s/{NO_CONVERSATION}"))
}

/// For a start that comes to nothing before there is a window.
pub fn refused(why: &str, file: &Path) -> ExitCode {
    // intentionally ignored: the code says the same to whoever has started this
    let _ = std::fs::write(file, format!("{:#}\n", bad(why.to_string())));
    ExitCode::from(1)
}

fn bad(why: String) -> Value {
    json!({ "is_good": false, "why": why })
}

pub fn run(app_home: PathBuf, file: &Path) -> ExitCode {
    let begun = Instant::now();
    let shown = Shown::default();
    let page = shown.clone();
    let file = file.to_path_buf();
    let built = tauri::Builder::default()
        .activate_ignoring_other_apps(false)
        .enable_macos_default_menu(false)
        .register_uri_scheme_protocol(SCHEME, move |_app, request| {
            page.serve(&request, crate::native::language())
        })
        .setup(move |app| {
            // No place in the Dock, no menu bar, and never in front of anything.
            app.set_activation_policy(ActivationPolicy::Prohibited);
            let handle = app.handle().clone();
            thread::spawn(move || {
                let found = look(&handle, &shown, &app_home, &file, begun);
                let is_good = found["is_good"] == true;
                let is_written = std::fs::write(&file, format!("{found:#}\n")).is_ok();
                handle.exit(i32::from(!(is_good && is_written)));
            });
            Ok(())
        })
        .build(crate::context());
    match built {
        // On macOS `run` ends the whole program and never comes back.
        Ok(app) => ExitCode::from(u8::try_from(app.run_return(|_app, _event| {})).unwrap_or(1)),
        Err(error) => {
            eprintln!("the window cannot open: {error}");
            ExitCode::from(1)
        }
    }
}

fn look(app: &AppHandle, shown: &Shown, app_home: &Path, file: &Path, begun: Instant) -> Value {
    let limit = begun + LIMIT;
    let started = launch(app_home, None).and_then(|mut launch| {
        launch.ending = Ending::after(LIMIT);
        Supervisor::start(&launch, START).map_err(|error| refusal::of_child(&error, app_home))
    });
    let mut running = match started {
        Ok(running) => running,
        Err(reason) => return bad(format!("{reason:?}")),
    };
    let served_ms = begun.elapsed().as_millis();
    let address = match running.page() {
        Ok(address) => address,
        Err(error) => return bad(format!("no code: {error:?}")),
    };
    shown.harness(running.origin().clone());
    let (titles, asked) = (channel(), Arc::new(Mutex::new(Vec::new())));
    let (title, wishes) = (titles.0, Arc::clone(&asked));
    let view = Look {
        is_seen: false,
        wish: Arc::new(move |wish| {
            let text = match wish {
                Wish::Again => "again".to_string(),
                Wish::Outside { shown, .. } => shown,
            };
            wishes
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(text);
        }),
        titled: Arc::new(move |text| {
            // intentionally ignored: after the last title that is waited for nobody listens
            let _ = title.send(text);
        }),
    };
    let (drawer, for_drawing) = (app.clone(), shown.clone());
    let (opened, is_open) = channel();
    let _posted = app.run_on_main_thread(move || {
        // intentionally ignored: whoever waits for the answer has its own limit
        let _ = opened.send(window::show(&drawer, &for_drawing, &address, &view));
    });
    match is_open.recv_timeout(limit.saturating_duration_since(Instant::now())) {
        Ok(Ok(())) => {}
        other => return bad(format!("no window: {other:?}")),
    }
    let soon = limit.min(Instant::now() + SIGNS_IN);
    let signed_in = wait(&titles.1, soon, |title| {
        title.contains(" · ") && !SIGN_IN.iter().any(|begin| title.starts_with(begin))
    });
    let Some(first_title) = signed_in else {
        return bad("the page was not signed in".to_string());
    };
    let page_ms = begun.elapsed().as_millis();
    let memory = memory();
    let state = running.look().state;
    let is_told = FileNotifier::new(&file.with_extension("notices"))
        .tell(Notice::Questions(1), Language::En)
        .is_ok();
    let Some(window) = app.get_webview_window(LABEL) else {
        return bad("the window has gone".to_string());
    };
    let is_seen = window.is_visible().unwrap_or(true) || window.is_focused().unwrap_or(true);
    let keeps_page = keeps_page(&window, shown, &titles.1, limit);
    let neighbours: Vec<Neighbour> = WAYS.iter().filter_map(|_| Neighbour::at(0).ok()).collect();
    if neighbours.len() != WAYS.len() {
        return bad("no port for a neighbour".to_string());
    }
    let evaluated = window.eval(hostile(&neighbours));
    let tried: Value = wait(&titles.1, limit, |title| title.starts_with(TRIED))
        .and_then(|title| serde_json::from_str(title.strip_prefix(TRIED)?).ok())
        .unwrap_or_default();
    let place = place_of(&window);
    let stays = place.starts_with(&running.origin().url()) && !place.contains("code=");
    let windows = app.webview_windows().len();
    let reached: Map<String, Value> = WAYS
        .iter()
        .zip(&neighbours)
        .filter_map(|(way, neighbour)| match neighbour.guests() {
            Some(guests) if guests.is_empty() => None,
            other => Some(((*way).to_string(), json!(other))),
        })
        .collect();
    let after = leaves_a_dead_port(app, shown, &titles.1, limit, running);
    let asked = asked.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let is_good = !is_seen
        && keeps_page
        && evaluated.is_ok()
        && tried["refused"] == CALLS.len()
        && tried["drawn"] == json!([404, 200])
        && reached.is_empty()
        && stays
        && windows == 1
        && after["web_ended_with"] == 0
        && after["place"] == PAGE
        && after["port_heard"] == json!([])
        && is_told
        && state.questions.is_some();
    json!({
        "is_good": is_good,
        "title": first_title,
        "served_ms": served_ms,
        "signed_in_ms": page_ms,
        "memory": memory,
        "was_seen": is_seen,
        "link_keeps_the_page": keeps_page,
        "calls_tried": CALLS.len(),
        "calls_refused": tried["refused"],
        "preview": tried["drawn"],
        "ways_tried": WAYS.len(),
        "neighbours_heard": reached,
        "asked_about": asked,
        "stays_at_home": stays,
        "windows": windows,
        "after_the_end": after,
    })
}

/// The server of the page ends, and another program takes its port at once. The page has to be gone from there, as `work.rs` does it.
fn leaves_a_dead_port(
    app: &AppHandle,
    shown: &Shown,
    titles: &Receiver<String>,
    limit: Instant,
    running: Supervisor,
) -> Value {
    let port = running.origin().port();
    let status = running.quit().and_then(|status| status.code());
    shown.refusal(Reason::Ended);
    let drawer = app.clone();
    let _posted = app.run_on_main_thread(move || window::back_home(&drawer));
    let begin = format!("{} ·", title(Reason::Ended, crate::native::language()));
    let named = wait(titles, limit, |title| title.starts_with(&begin));
    let other = Neighbour::at(port);
    thread::sleep(LISTENS);
    json!({
        "web_ended_with": status,
        "title": named,
        "place": app.get_webview_window(LABEL).map(|window| place_of(&window)),
        "port_heard": other.ok().and_then(|other| other.guests()),
    })
}

fn place_of(window: &WebviewWindow) -> String {
    window.url().map(|url| url.to_string()).unwrap_or_default()
}

fn wait(titles: &Receiver<String>, limit: Instant, fits: impl Fn(&str) -> bool) -> Option<String> {
    loop {
        let left = limit.checked_duration_since(Instant::now())?;
        let title = titles.recv_timeout(left).ok()?;
        if fits(&title) {
            return Some(title);
        }
    }
}

struct Row<'a> {
    pid: u32,
    parent: u32,
    kib: u64,
    age: u64,
    name: &'a str,
}

/// The memory of this program and of those that it has started, in KiB. The web view works in programs of the system that belong to nobody
/// by their number, so they are found as those that began after this one.
fn memory() -> Value {
    let own = std::process::id();
    let table = Command::new("/bin/ps")
        .args(["-axo", "pid=,ppid=,rss=,etime=,comm="])
        .output()
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
        .unwrap_or_default();
    let rows: Vec<Row> = table
        .lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let pid = words.next()?.parse().ok()?;
            let parent = words.next()?.parse().ok()?;
            let kib = words.next()?.parse().ok()?;
            let age = seconds(words.next()?)?;
            let name = line.split_whitespace().nth(4)?;
            Some(Row {
                pid,
                parent,
                kib,
                age,
                name,
            })
        })
        .collect();
    let age = rows
        .iter()
        .find(|row| row.pid == own)
        .map_or(0, |row| row.age);
    let sum = |fits: &dyn Fn(&Row) -> bool| -> u64 {
        rows.iter().filter(|row| fits(row)).map(|row| row.kib).sum()
    };
    json!({
        "shell_kib": sum(&|row| row.pid == own),
        "web_kib": sum(&|row| row.parent == own && row.name != "/bin/ps"),
        "web_view_kib": sum(&|row| row.name.contains("com.apple.WebKit") && row.age <= age),
    })
}

/// `[[days-]hours:]minutes:seconds`
fn seconds(age: &str) -> Option<u64> {
    let (days, rest) = age.split_once('-').unwrap_or(("0", age));
    rest.split(':')
        .try_fold(0, |sum: u64, part| {
            Some(sum * 60 + part.parse::<u64>().ok()?)
        })
        .and_then(|sum| Some(sum + days.parse::<u64>().ok()? * 86_400))
}

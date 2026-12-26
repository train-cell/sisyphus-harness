//! `--check FILE`: the whole way from the start of the program to a page that is signed in, without a window that anybody sees, without
//! the focus, the menu bar or a notification. Then the page tries what it may not do. What was found goes into the file, and the program
//! ends by itself.
use crate::shell::{START, launch};
use crate::window::{self, LABEL, Look, Shown, Wish};
use desktop_core::notify::{FileNotifier, Notifier};
use desktop_core::pages::{PAGE, SCHEME};
use desktop_core::refusal;
use desktop_core::supervisor::Supervisor;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{ActivationPolicy, AppHandle, Manager};

const LIMIT: Duration = Duration::from_secs(60);
/// The titles of the page while nobody is signed in. A test holds them beside the words of the page.
const SIGN_IN: [&str; 2] = ["Sign in ·", "Σύνδεση ·"];
const TRIED: &str = "tried ";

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

/// The page asks for each call and for places it may not go. Its title then says how many calls were refused.
fn hostile() -> String {
    let calls = json!(CALLS);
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
  const go = (address) => {{ const link = document.createElement("a"); link.href = address; document.body.append(link); link.click(); link.remove(); }};
  for (const address of ["file:///etc/hosts", "data:text/html,<p>x", "shell://localhost/", "http://127.0.0.1:1/", "https://example.org/a?b"]) go(address);
  window.open("https://example.com/new");
  setTimeout(() => {{ document.title = "{TRIED}" + refused; }}, 700);
}})();"#
    )
}

pub fn run(app_home: PathBuf, file: &Path) -> ExitCode {
    let begun = Instant::now();
    let shown = Shown::default();
    let page = shown.clone();
    let code = Arc::new(AtomicU8::new(1));
    let (says, file) = (Arc::clone(&code), file.to_path_buf());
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
                says.store(u8::from(!(is_good && is_written)), Ordering::SeqCst);
                handle.exit(0);
            });
            Ok(())
        })
        .build(tauri::generate_context!());
    match built {
        Ok(app) => app.run(|_app, _event| {}),
        Err(error) => eprintln!("the window cannot open: {error}"),
    }
    ExitCode::from(code.load(Ordering::SeqCst))
}

fn look(app: &AppHandle, shown: &Shown, app_home: &Path, file: &Path, begun: Instant) -> Value {
    let bad = |why: String| json!({ "is_good": false, "why": why });
    let started = launch(app_home, None).and_then(|launch| {
        Supervisor::start(&launch, START.min(LIMIT))
            .map_err(|error| refusal::of_child(&error, app_home))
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
    match is_open.recv_timeout(LIMIT) {
        Ok(Ok(())) => {}
        other => return bad(format!("no window: {other:?}")),
    }
    let limit = begun + LIMIT;
    let signed_in = wait(&titles.1, limit, |title| {
        !title.is_empty() && !SIGN_IN.iter().any(|begin| title.starts_with(begin))
    });
    let Some(first_title) = signed_in else {
        return bad("the page was not signed in".to_string());
    };
    let page_ms = begun.elapsed().as_millis();
    let memory = memory();
    let state = running.look().state;
    let is_told = FileNotifier::new(&file.with_extension("notices"))
        .tell("one")
        .is_ok();
    let Some(window) = app.get_webview_window(LABEL) else {
        return bad("the window has gone".to_string());
    };
    let is_seen = window.is_visible().unwrap_or(true) || window.is_focused().unwrap_or(true);
    let evaluated = window.eval(hostile());
    let refused = wait(&titles.1, limit, |title| title.starts_with(TRIED))
        .and_then(|title| title.strip_prefix(TRIED)?.parse::<usize>().ok());
    let place = window.url().map(|url| url.to_string()).unwrap_or_default();
    let stays = place.starts_with(&running.origin().url()) && !place.contains("code=");
    let windows = app.webview_windows().len();
    let ended = running.quit().and_then(|status| status.code());
    let asked = asked.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let is_good = !is_seen
        && evaluated.is_ok()
        && refused == Some(CALLS.len())
        && stays
        && windows == 1
        && ended == Some(0)
        && is_told
        && state.questions.is_some();
    json!({
        "is_good": is_good,
        "title": first_title,
        "served_ms": served_ms,
        "signed_in_ms": page_ms,
        "memory": memory,
        "was_seen": is_seen,
        "calls_tried": CALLS.len(),
        "calls_refused": refused,
        "asked_about": asked,
        "stays_at_home": stays,
        "windows": windows,
        "web_ended_with": ended,
        "page": PAGE,
    })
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

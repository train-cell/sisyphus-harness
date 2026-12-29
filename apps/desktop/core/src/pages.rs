//! The two pages of the window itself: that the harness starts, and why there is no page of it, with a way to try again. They have no
//! script and load nothing.
use crate::language::Language;
use crate::refusal::{Reason, words};
use harness_protocol::brand::NAME;

/// Only the web view of this window knows these addresses. No other program can call them, because this scheme is
/// not registered with the system. The one that is (`link.rs`) shows a conversation and nothing else.
pub const SCHEME: &str = "shell";
pub const PAGE: &str = "shell://localhost/";
pub const AGAIN: &str = "shell://localhost/again";

const STYLE: &str = "\
:root{color-scheme:light dark}\
body{font:1rem/1.6 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:Canvas;color:CanvasText}\
main{max-width:34rem;padding:2rem}\
h1{font-size:1.4rem;margin:0 0 1rem}\
a{display:inline-block;margin-top:1rem;padding:.6rem 1.2rem;border:2px solid currentColor;border-radius:.5rem;color:inherit;text-decoration:none}\
a:focus-visible{outline:3px solid Highlight;outline-offset:3px}";

/// What the page may load: nothing. The style stands in the page.
pub const POLICY: &str = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// What the page of a refusal is called.
pub fn title(reason: Reason, language: Language) -> &'static str {
    match (reason, language) {
        (Reason::Ended, Language::En) => "The page has ended",
        (Reason::Ended, Language::El) => "Η σελίδα έκλεισε",
        (_, Language::En) => "The window cannot open",
        (_, Language::El) => "Το παράθυρο δεν μπορεί να ανοίξει",
    }
}

pub fn refusal(reason: Reason, language: Language) -> String {
    let title = title(reason, language);
    let again = match language {
        Language::En => "Try again",
        Language::El => "Δοκίμασε ξανά",
    };
    let text = escaped(&words(reason, language));
    let body = format!("<h1>{title}</h1><p>{text}</p><a href=\"{AGAIN}\">{again}</a>");
    page(title, &body, language)
}

/// Until the page of the harness is there. The first start of a day takes some seconds, and a window that shows nothing looks broken.
pub fn starting(language: Language) -> String {
    let title = match language {
        Language::En => "Starting…",
        Language::El => "Ξεκινά…",
    };
    page(
        title,
        &format!("<h1 role=\"status\">{title}</h1>"),
        language,
    )
}

fn page(title: &str, body: &str, language: Language) -> String {
    let code = match language {
        Language::En => "en",
        Language::El => "el",
    };
    let name = escaped(NAME);
    format!(
        "<!doctype html><html lang=\"{code}\"><head><meta charset=\"utf-8\"><title>{title} · {name}</title>\
<meta name=\"viewport\" content=\"width=device-width\"><style>{STYLE}</style></head><body><main>{body}</main></body></html>"
    )
}

fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

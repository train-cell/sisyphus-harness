//! How much of each kind of text there is, by the plain guess. A request of the harness is JSON with whole files in it, so the kind is asked
//! for every line: the same line has then the same kind in the body of a request and in the text that is counted before it.

use crate::count::class::{classify, index};
use crate::count::guess::tenths;
use harness_protocol::contracts_generated::tokenizer_generated::TextClass;

/// The plain guess of a text or a request, for each kind of text in the order of `CLASSES`. In tenths of a token.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Weighed {
    guesses: [u64; 5],
    most: [u64; 5],
    pub(super) odd: u64,
}

impl Weighed {
    /// The tokens of each kind.
    #[must_use]
    pub fn guesses(&self) -> [u64; 5] {
        self.guesses.map(|tenths| tenths.div_ceil(10))
    }

    /// The same before it is rounded. The numbers of many short texts are added up, and each rounding would add to them.
    pub(super) fn exact(&self) -> [f64; 5] {
        self.guesses.map(|tenths| tenths as f64 / 10.0)
    }

    /// The bound of each kind.
    pub(super) fn most(&self) -> [f64; 5] {
        self.most.map(|tenths| tenths as f64 / 10.0)
    }

    /// What all of it hardly ever costs more than.
    #[must_use]
    pub fn bound(&self) -> u64 {
        self.most.iter().sum::<u64>().div_ceil(10)
    }

    fn add(&mut self, text: &str, told: Option<TextClass>) {
        let mut plain = String::new();
        for line in Lines(text) {
            let line = without_escapes(line, &mut plain);
            let kind = index(told.unwrap_or_else(|| kind_of(line)));
            let found = tenths(line);
            // As in the plain guess, half of the upper bound is the least. For each line, so that a text costs the same in one piece or in many.
            self.guesses[kind] += found.likely.max(found.most.div_ceil(2));
            self.most[kind] += found.most;
            self.odd += found.odd;
        }
    }
}

/// Names with values after them cost what they cost in a tool schema, also in a file of JSON. One such pair in so many letters is enough.
const LETTERS_OF_A_PAIR: usize = 40;

fn kind_of(line: &str) -> TextClass {
    let bytes = line.as_bytes();
    let next = bytes.iter().skip(1);
    let pairs = bytes.iter().zip(next);
    let pairs = pairs.filter(|two| *two == (&b'"', &b':')).count();
    if pairs > 0 && line.len() <= pairs * LETTERS_OF_A_PAIR {
        TextClass::ToolSchema
    } else {
        classify(line)
    }
}

/// The lines of a text, each with the line breaks before it: a tokenizer takes them together with the space at the beginning of a line.
/// In JSON a line break inside of a text is written as `\n`, and counts as one too. The next thing in a list begins a line, and so does a
/// text after its name: that keeps the messages of a request apart from each other and from the names around them.
struct Lines<'a>(&'a str);

impl<'a> Iterator for Lines<'a> {
    type Item = &'a str;

    fn next(&mut self) -> Option<&'a str> {
        if self.0.is_empty() {
            return None;
        }
        let bytes = self.0.as_bytes();
        let (mut at, mut has_begun) = (0, false);
        while at < bytes.len() {
            let is_escape = bytes[at] == b'\\';
            let is_break = bytes[at] == b'\n' || (is_escape && bytes.get(at + 1) == Some(&b'n'));
            let is_next = match (at.checked_sub(1).map(|before| bytes[before]), bytes[at]) {
                (Some(b','), b'{') => bytes.get(at + 1) == Some(&b'"'),
                (Some(b'"'), _) => bytes[..at].ends_with(b"\":\""),
                _ => false,
            };
            if (is_break && has_begun) || is_next {
                break;
            }
            has_begun |= !is_break;
            // The byte after a backslash belongs to it, unless it is the beginning of a longer letter.
            at += if is_escape && bytes.get(at + 1).is_some_and(u8::is_ascii) {
                2
            } else {
                1
            };
            // Most letters are none of these. After a quote the question above has to be asked for the next one.
            if !matches!(bytes[at - 1], b'"' | b'\n') || is_escape {
                let ordinary = |byte: &&u8| !matches!(byte, b'\n' | b'\\' | b'{' | b'"');
                let more = bytes[at..].iter().take_while(ordinary).count();
                has_begun |= more > 0;
                at += more;
            }
        }
        let (line, rest) = self.0.split_at(at);
        self.0 = rest;
        Some(line)
    }
}

/// The provider counts a text and not its JSON, so an escape is the one letter that it stands for.
fn without_escapes<'a>(line: &'a str, room: &'a mut String) -> &'a str {
    if !line.contains('\\') {
        return line;
    }
    room.clear();
    let mut rest = line;
    while let Some((before, after)) = rest.split_once('\\') {
        room.push_str(before);
        let meant = match after.as_bytes().first() {
            Some(b'n') => '\n',
            Some(b't') => '\t',
            Some(b'r') => '\r',
            Some(b'"') => '"',
            Some(b'\\') => '\\',
            _ => {
                room.push('\\');
                rest = after;
                continue;
            }
        };
        room.push(meant);
        rest = &after[1..];
    }
    room.push_str(rest);
    room
}

/// Weighs one text. Whoever knows its kind says so: a tool schema looks like code.
#[must_use]
pub fn weigh(text: &str, told: Option<TextClass>) -> Weighed {
    let mut found = Weighed::default();
    found.add(text, told);
    found
}

/// Weighs the body of a request to a provider: its tools as tools, and everything else by its lines. `None` when it has pictures, sound or
/// files in it, because their tokens have nothing to do with their letters.
#[must_use]
pub fn weigh_body(body: &str) -> Option<Weighed> {
    let (tools, has_media) = parts(body);
    if has_media {
        return None;
    }
    let mut found = Weighed::default();
    match tools {
        None => found.add(body, None),
        Some((from, to)) => {
            found.add(&body[..from], None);
            found.add(&body[from..to], Some(TextClass::ToolSchema));
            found.add(&body[to..], None);
        }
    }
    Some(found)
}

/// What a part of a message is called when it is no text, by the provider.
const MEDIA: [&str; 8] = [
    "image",
    "image_url",
    "input_image",
    "input_audio",
    "audio",
    "document",
    "file",
    "input_file",
];

/// Where the tools of a request stand, and whether it has anything that is no text. It reads the JSON once and builds nothing.
fn parts(body: &str) -> (Option<(usize, usize)>, bool) {
    let bytes = body.as_bytes();
    let (mut depth, mut at) = (0_usize, 0_usize);
    let mut tools: Option<(usize, usize)> = None;
    // The last text that stood before a colon, and whether the tools begin with the next value.
    let mut before: Option<&str> = None;
    let mut last: Option<&str> = None;
    let mut begins = false;
    while at < bytes.len() {
        match bytes[at] {
            b'"' => {
                let from = at + 1;
                at = from;
                while at < bytes.len() && bytes[at] != b'"' {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
                let text = body.get(from..at.min(bytes.len()));
                if before == Some("type") && text.is_some_and(|kind| MEDIA.contains(&kind)) {
                    return (None, true);
                }
                (before, last) = (None, text);
            }
            b':' => {
                before = last.take();
                begins = depth == 1 && before == Some("tools");
            }
            b'{' | b'[' => {
                if begins {
                    tools = Some((at, bytes.len()));
                    begins = false;
                }
                depth += 1;
                before = None;
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                if let Some((from, to)) = &mut tools
                    && depth == 1
                    && *to == bytes.len()
                    && *from < at
                {
                    *to = at + 1;
                }
            }
            _ => {}
        }
        at += 1;
    }
    (tools, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::count::guess;

    #[test]
    fn a_line_begins_with_its_line_breaks_also_inside_of_json() {
        let lines = |text| Lines(text).collect::<Vec<&str>>();
        assert_eq!(
            lines("one\n  two\\n\\nthree\n"),
            ["one", "\n  two", "\\n\\nthree", "\n"]
        );
        // A backslash of the text itself is written twice, and the letter after it ends no line.
        assert_eq!(lines(r"C:\\new"), [r"C:\\new"]);
        assert_eq!(
            lines(r#"[{"a":1},{"b":2}]"#),
            [r#"[{"a":1},"#, r#"{"b":2}]"#]
        );
        assert_eq!(lines(r#"{"a":"one"}"#), [r#"{"a":""#, r#"one"}"#]);
        assert_eq!(lines(""), [""; 0]);
        for odd in ["ends with \\", "\\έ\\", "\\\n"] {
            assert_eq!(lines(odd).concat(), odd);
        }
    }

    #[test]
    fn a_text_weighs_the_same_with_and_without_its_json() {
        let text = "fn main() {\n\tlet path = \"new\";\n\n    // Σύνολο\n}\n";
        let json = serde_json::to_string(text).expect("json");
        let inside = &json[1..json.len() - 1];
        assert_ne!(inside, text);
        assert_eq!(weigh(inside, None), weigh(text, None));
    }

    #[test]
    fn a_text_of_one_line_weighs_what_the_plain_guess_says() {
        for text in [
            "Look why the test breaks.",
            "Δες γιατί σπάει το τεστ",
            "let a = b[7];",
            "{}",
        ] {
            let (found, plain) = (weigh(text, None), guess(text));
            // The plain guess has two tokens more for the marks around the text.
            assert_eq!(found.bound() + 2, plain.upper, "{text}");
            assert!(
                plain.tokens - found.guesses().iter().sum::<u64>() <= 1,
                "{text}"
            );
        }
    }

    #[test]
    fn the_tools_of_a_request_are_weighed_as_tools_wherever_they_stand() {
        let schema = r#"[{"name":"read","about":"a \"tools\": [ ] }"}]"#;
        let message = r#"[{"role":"user","content":"say \"tools\":[1] and go"}]"#;
        let first = format!(r#"{{"model":"m","tools":{schema},"messages":{message}}}"#);
        let last = format!(r#"{{"model":"m","messages":{message},"tools" : {schema}}}"#);
        for body in [&first, &last] {
            let (tools, has_media) = parts(body);
            let (from, to) = tools.expect("tools");
            assert_eq!((&body[from..to], has_media), (schema, false));
            let mut found = weigh(schema, Some(TextClass::ToolSchema));
            found.add(&body[..from], None);
            found.add(&body[to..], None);
            assert_eq!(weigh_body(body), Some(found));
        }
        assert_eq!(
            parts(&format!(r#"{{"messages":{message}}}"#)),
            (None, false)
        );
        assert_eq!(parts(r#"{"a":{"tools":[1]}}"#), (None, false));
    }

    #[test]
    fn a_request_with_a_picture_is_not_weighed_and_words_about_pictures_are() {
        let of =
            |content: &str| format!(r#"{{"messages":[{{"role":"user","content":{content}}}]}}"#);
        for kind in MEDIA {
            assert_eq!(
                weigh_body(&of(&format!(r#"[{{"type": "{kind}","data":"QUJD"}}]"#))),
                None
            );
        }
        let words = of(r#""write {\"type\":\"image\"} into the file""#);
        assert!(weigh_body(&words).is_some());
        assert!(weigh_body(&of(r#"[{"type":"text","text":"image"}]"#)).is_some());
    }

    #[test]
    fn a_body_that_is_no_json_is_weighed_without_an_error() {
        for body in [
            "",
            "\"",
            "\"\\",
            "}}}}",
            "[[[[",
            "{\"tools\":",
            "{\"tools\":[",
            "ένα",
        ] {
            assert!(weigh_body(body).is_some(), "{body}");
        }
    }
}

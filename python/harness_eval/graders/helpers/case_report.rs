//! Reports what came out of one call of the judged code, as one line of text.
//!
//! This file is a module of the program with the cases. The grader reads the lines after the
//! program has ended and compares them in its own process. Nothing here knows a right value.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::io::Write as _;
use std::panic::{AssertUnwindSafe, catch_unwind};

/// A value that a case can report. Only types of the standard library are one: the crate of the
/// judged code cannot name this trait, so a type of its own does not compile here.
pub trait Case {
    fn json(&self) -> String;
}

macro_rules! numbers {
    ($($kind:ty)*) => { $(impl Case for $kind {
        fn json(&self) -> String { self.to_string() }
    })* };
}
numbers!(u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize bool);

macro_rules! fractions {
    ($($kind:ty)*) => { $(impl Case for $kind {
        fn json(&self) -> String {
            if self.is_finite() { format!("{self:?}") } else { format!(r#"{{"$number":"{self}"}}"#) }
        }
    })* };
}
fractions!(f32 f64);

impl Case for str {
    fn json(&self) -> String {
        let mut out = String::from('"');
        for letter in self.chars() {
            match letter {
                '"' | '\\' => out.extend(['\\', letter]),
                '\0'..='\u{1f}' => write!(out, "\\u{:04x}", letter as u32).unwrap(),
                _ => out.push(letter),
            }
        }
        out + "\""
    }
}

impl Case for String {
    fn json(&self) -> String {
        self.as_str().json()
    }
}

impl Case for char {
    fn json(&self) -> String {
        self.to_string().json()
    }
}

impl Case for () {
    fn json(&self) -> String {
        String::from(r#"{"$tuple":[]}"#)
    }
}

impl<T: Case + ?Sized> Case for &T {
    fn json(&self) -> String {
        (**self).json()
    }
}

impl<T: Case> Case for Option<T> {
    fn json(&self) -> String {
        match self.as_ref().map(Case::json) {
            None => String::from("null"),
            Some(inner) if inner == "null" => String::from(r#"{"$some":null}"#),
            Some(inner) => inner,
        }
    }
}

impl<T: Case, E: Case> Case for Result<T, E> {
    fn json(&self) -> String {
        match self {
            Ok(value) => format!(r#"{{"$ok":{}}}"#, value.json()),
            Err(error) => format!(r#"{{"$err":{}}}"#, error.json()),
        }
    }
}

impl<T: Case> Case for [T] {
    fn json(&self) -> String {
        format!(
            "[{}]",
            self.iter().map(Case::json).collect::<Vec<_>>().join(",")
        )
    }
}

impl<T: Case, const N: usize> Case for [T; N] {
    fn json(&self) -> String {
        self.as_slice().json()
    }
}

impl<T: Case> Case for Vec<T> {
    fn json(&self) -> String {
        self.as_slice().json()
    }
}

macro_rules! tuples {
    ($($($name:ident $place:tt)+;)*) => { $(impl<$($name: Case),+> Case for ($($name,)+) {
        fn json(&self) -> String {
            format!(r#"{{"$tuple":[{}]}}"#, [$(self.$place.json()),+].join(","))
        }
    })* };
}
tuples!(A 0; A 0 B 1; A 0 B 1 C 2; A 0 B 1 C 2 D 3;);

/// Sorted, because a hash map has no order of its own.
fn pairs(mut found: Vec<String>) -> String {
    found.sort();
    format!(r#"{{"$map":[{}]}}"#, found.join(","))
}

impl<K: Case, V: Case> Case for BTreeMap<K, V> {
    fn json(&self) -> String {
        pairs(
            self.iter()
                .map(|(key, value)| format!("[{},{}]", key.json(), value.json()))
                .collect(),
        )
    }
}

impl<K: Case, V: Case, S> Case for HashMap<K, V, S> {
    fn json(&self) -> String {
        pairs(
            self.iter()
                .map(|(key, value)| format!("[{},{}]", key.json(), value.json()))
                .collect(),
        )
    }
}

/// Call it, and report its value under this name, or that it panicked.
pub fn report<T: Case>(name: &str, call: impl FnOnce() -> T) {
    let said = match catch_unwind(AssertUnwindSafe(|| call().json())) {
        Ok(value) => format!(r#""value":{value}"#),
        Err(_) => String::from(r#""raises":["panic"]"#),
    };
    // On a line of its own, because the judged code may print too.
    let line = format!("\ncase: {{\"name\":{},{said}}}\n", name.json());
    let mut out = std::io::stdout().lock();
    out.write_all(line.as_bytes())
        .and_then(|()| out.flush())
        .expect("the output is closed");
}

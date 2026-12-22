//! The place of a value inside the checked value, written as a JSON pointer (RFC 6901).

/// One place on the way down. The pointer text is made only for an error: made for every value, a long
/// key would be copied once for each item below it, and a small input could keep the caller busy.
#[derive(Debug, Clone, Copy)]
pub struct Place<'a> {
    up: Option<&'a Place<'a>>,
    step: Step<'a>,
}

#[derive(Debug, Clone, Copy)]
enum Step<'a> {
    Root,
    Key(&'a str),
    Index(usize),
}

impl<'a> Place<'a> {
    #[must_use]
    pub const fn root() -> Self {
        Self {
            up: None,
            step: Step::Root,
        }
    }

    #[must_use]
    pub const fn key(&'a self, key: &'a str) -> Self {
        Self {
            up: Some(self),
            step: Step::Key(key),
        }
    }

    #[must_use]
    pub const fn index(&'a self, index: usize) -> Self {
        Self {
            up: Some(self),
            step: Step::Index(index),
        }
    }

    /// The JSON pointer. `~` and `/` inside a key are escaped.
    #[must_use]
    pub fn pointer(&self) -> String {
        let mut text = self.up.map(Self::pointer).unwrap_or_default();
        match self.step {
            Step::Root => {}
            Step::Key(key) => {
                text.push('/');
                text.push_str(&key.replace('~', "~0").replace('/', "~1"));
            }
            Step::Index(index) => {
                text.push('/');
                text.push_str(&index.to_string());
            }
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pointer_names_every_step_and_escapes_keys() {
        let root = Place::root();
        let key = root.key("α/β~");
        let item = key.index(3);
        assert_eq!(root.pointer(), "");
        assert_eq!(item.pointer(), "/α~1β~0/3");
        assert_eq!(item.key("").pointer(), "/α~1β~0/3/");
    }
}

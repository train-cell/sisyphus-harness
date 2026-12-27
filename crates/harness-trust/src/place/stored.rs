//! What the owner may store as a place. The schema says what a place looks like (`schemas/place.schema.json`), and what a schema cannot say
//! is said here.

use super::Refusal;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use harness_protocol::contracts_generated::place_generated::{
    Place, PlaceContainer, PlaceList, PlaceName, PlaceRemote,
};
use harness_protocol::validate;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::collections::HashSet;

/// The variables that may go along to another computer, with those that begin with `LC_`. None names a place of this computer, a program or
/// a secret.
const TRAVELS: [&str; 9] = [
    "LANG",
    "LANGUAGE",
    "TZ",
    "TERM",
    "COLORTERM",
    "NO_COLOR",
    "FORCE_COLOR",
    "CLICOLOR",
    "CI",
];

/// Reads one place. What is not known is refused, and so is every place that opens more than one folder of a project or of a computer.
pub fn parse(value: &Value) -> Result<Place, Refusal> {
    let place = read("Place", value)?;
    check(&place)?;
    Ok(place)
}

/// Reads the list of all places. One that does not hold refuses the whole list: the owner has said something, and nobody knows what.
pub fn parse_list(value: &Value) -> Result<PlaceList, Refusal> {
    let list: PlaceList = read("PlaceList", value)?;
    let mut names = HashSet::new();
    for place in &list.places {
        check(place)?;
        let PlaceName(name) = name_of(place);
        if !names.insert(name) {
            let why = format!("two places have the name {name}");
            return Err(Refusal::new("ERR_SAME_NAME", why));
        }
    }
    Ok(list)
}

/// The name by which a model asks for a place.
#[must_use]
pub const fn name_of(place: &Place) -> &PlaceName {
    match place {
        Place::Container(container) => &container.name,
        Place::Remote(remote) => &remote.name,
    }
}

fn read<T: DeserializeOwned>(kind: &str, value: &Value) -> Result<T, Refusal> {
    validate(kind, value).map_err(|error| {
        let why = format!("{} {}", error.path, error.message);
        Refusal::new(error.code.as_str(), why.trim())
    })?;
    // What fits the schema fits the type that is made from it.
    serde_json::from_value(value.clone())
        .map_err(|error| Refusal::new("ERR_SHAPE", error.to_string()))
}

fn check(place: &Place) -> Result<(), Refusal> {
    match place {
        Place::Container(container) => check_container(container),
        Place::Remote(remote) => check_remote(remote),
    }
}

fn check_container(container: &PlaceContainer) -> Result<(), Refusal> {
    let mut parts = container.image.split('/');
    if parts.any(|part| part.is_empty() || part == "..") {
        let why = "the name of an image has no empty part and does not lead back";
        return Err(Refusal::new("ERR_IMAGE", why));
    }
    Ok(())
}

fn check_remote(remote: &PlaceRemote) -> Result<(), Refusal> {
    if remote.user == "root" {
        let why = "a command on another computer never runs as root";
        return Err(Refusal::new("ERR_USER_ROOT", why));
    }
    if is_a_home(&remote.folder.0) {
        let why = "a home is no folder for commands: name a folder of a project in it";
        return Err(Refusal::new("ERR_REMOTE_PATH", why));
    }
    if !is_a_key(&remote.host_key) {
        let why = "the host key is cut, or it is of another kind than it says";
        return Err(Refusal::new("ERR_HOST_KEY", why));
    }
    if let Some(name) = remote.env.iter().find(|name| !may_travel(&name.0)) {
        let why = format!("the variable {} does not go to another computer", name.0);
        return Err(Refusal::new("ERR_ENV", why));
    }
    Ok(())
}

fn may_travel(name: &str) -> bool {
    TRAVELS.contains(&name) || name.starts_with("LC_")
}

/// A home as a whole, or a folder of homes, by the names that systems give them. Nobody here can ask the other computer.
fn is_a_home(folder: &str) -> bool {
    let folder = folder.to_ascii_lowercase();
    let parts: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    matches!(
        parts.as_slice(),
        [] | ["root"]
            | ["var", "root"]
            | ["private", "var", "root"]
            | ["home" | "users"]
            | ["home" | "users", _]
            | ["usr" | "export" | "var", "home"]
            | ["usr" | "export" | "var", "home", _]
    )
}

/// A public key says its own kind in its first bytes, and says how long each part of it is.
fn is_a_key(line: &str) -> bool {
    let Some((kind, body)) = line.split_once(' ') else {
        return false;
    };
    let Ok(bytes) = STANDARD.decode(body) else {
        return false;
    };
    let mut parts = Vec::new();
    let mut rest = bytes.as_slice();
    while let Some((length, more)) = rest.split_first_chunk::<4>() {
        let length = u32::from_be_bytes(*length) as usize;
        let Some((part, after)) = more.split_at_checked(length) else {
            return false;
        };
        parts.push(part);
        rest = after;
    }
    rest.is_empty() && parts.len() >= 2 && parts[0] == kind.as_bytes()
}

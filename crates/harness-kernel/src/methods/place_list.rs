//! `trust.place_add`, `trust.place_list` and `trust.place_remove`: the places beside the sandbox where a command may run (D71). They stand in
//! `$APP_HOME/config/places.json`. Only the owner writes them, and a model names one of them: what a place may do is never a word of a model.
//!
//! The key of a remote place lies in `$APP_HOME/secrets/places/<name>`. Nobody is ever shown more of it than its public half.

use super::trust::value_of;
use super::{Context, decode};
use crate::errors::KernelError;
use harness_guards::{Fault, Settings};
use harness_protocol::contracts_generated::place_generated::{Place, PlaceList, PlaceName};
use harness_store::fsx;
use harness_trust::TrustError;
use harness_trust::place::key::Key;
use harness_trust::place::{self, name_of};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const NAME: &str = "places.json";

fn invalid(why: &str) -> KernelError {
    let text = format!("config/{NAME} does not count: {why}");
    KernelError::new(-32005, "ERR_SETTINGS_INVALID", text)
}

fn missing() -> KernelError {
    harness_ledger::LedgerError::NotFound("place".into()).into()
}

fn refused(why: &str) -> KernelError {
    KernelError::contract_rule("/place", why)
}

/// The places of now. One that cannot be read takes all of them away: the owner has said something, and nobody knows what.
pub(super) fn stored(home: &Path) -> Result<PlaceList, KernelError> {
    let value: Value = match Settings::new(home, NAME).read() {
        Ok(value) => value,
        Err(Fault::Missing) => return Ok(PlaceList { places: Vec::new() }),
        Err(fault) => return Err(invalid(fault.as_str())),
    };
    place::parse_list(&value).map_err(|refusal| invalid(&refusal.to_string()))
}

/// The place with this name.
pub(super) fn named(home: &Path, name: &str) -> Result<Place, KernelError> {
    let places = stored(home)?.places.into_iter();
    places
        .into_iter()
        .find(|place| name_of(place).0 == name)
        .ok_or_else(missing)
}

fn key_file(home: &Path, name: &PlaceName) -> PathBuf {
    // The name has small letters, digits and dashes only (`PlaceName`), so it names a file here and no other place.
    home.join("secrets/places").join(&name.0)
}

/// The key of a remote place, for the one program that needs it.
pub(super) fn key_of(home: &Path, name: &PlaceName) -> Result<Key, KernelError> {
    let text = std::fs::read_to_string(key_file(home, name)).map(Zeroizing::new);
    let text = text
        .map_err(|_| invalid("the key of this place is not there; remove it and add it again"))?;
    Key::parse(&text).map_err(|refusal| TrustError::from(refusal).into())
}

fn store_failed<E>(_: E) -> KernelError {
    KernelError::new(-32603, "ERR_INTERNAL", "the place cannot be written")
}

/// A place as people see it. The public half goes into the list of allowed keys on the other computer.
fn shown(home: &Path, place: &Place) -> Result<Value, KernelError> {
    let public = match place {
        Place::Container(_) => None,
        Place::Remote(remote) => key_of(home, &remote.name).ok(),
    };
    Ok(json!({
        "place": value_of(place)?,
        "public_key": public.map(|key| key.public().to_owned()),
    }))
}

#[derive(Serialize, Deserialize)]
struct NewPlace {
    place: Value,
    /// The text of a private key that the owner has. Without it the kernel makes one.
    #[serde(default)]
    key: Option<String>,
}

/// `trust.place_add`: the owner stores one more place. One that is there is not changed: whoever has said yes to it has read the old one.
pub fn place_add(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: NewPlace = decode(params)?;
    let given = ask.key.map(Zeroizing::new);
    let place = place::parse(&ask.place).map_err(TrustError::from)?;
    let key = match (&place, given) {
        (Place::Container(_), None) => None,
        (Place::Container(_), Some(_)) => return Err(refused("a container has no key")),
        (Place::Remote(_), None) => Some(Key::new().map_err(TrustError::from)?),
        (Place::Remote(_), Some(text)) => Some(Key::parse(&text).map_err(TrustError::from)?),
    };
    let app = context.app;
    // It is kept with every approval and shown to people.
    if app.trust.reveals(&ask.place)? {
        return Err(refused("a stored secret stands in the place"));
    }
    let home = app.home.root();
    let _one_at_a_time = app.trust.one_act();
    let mut list = stored(home)?;
    let name = name_of(&place).clone();
    if list.places.iter().any(|other| *name_of(other) == name) {
        return Err(refused("a place with this name is there; remove it first"));
    }
    list.places.push(place.clone());
    // What cannot be read again is not written.
    place::parse_list(&value_of(&list)?).map_err(TrustError::from)?;
    let file = key_file(home, &name);
    if let Some(key) = &key {
        let folder = file.parent().ok_or_else(KernelError::internal)?;
        fsx::create_private_dir(folder).map_err(store_failed)?;
        // First the key: a place without one would be useless, and a key without a place harms nobody.
        fsx::atomic_write(&file, key.text().as_bytes(), fsx::PRIVATE_FILE).map_err(store_failed)?;
    }
    if let Err(error) = Settings::new(home, NAME).write(&list) {
        fsx::remove_file_if_exists(&file).map_err(store_failed)?;
        return Err(store_failed(error));
    }
    shown(home, &place)
}

/// `trust.place_list`.
pub fn place_list(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    super::only_keys(params, &[])?;
    let home = context.app.home.root();
    let places = stored(home)?.places;
    let places: Vec<Value> = places
        .iter()
        .map(|place| shown(home, place))
        .collect::<Result<_, _>>()?;
    Ok(json!({"places": places}))
}

#[derive(Serialize, Deserialize)]
struct PlaceRef {
    name: String,
}

/// `trust.place_remove`: the place and its key are gone. A yes that was given for it is worth nothing any more.
pub fn place_remove(context: &Context<'_>, params: &Value) -> Result<Value, KernelError> {
    let ask: PlaceRef = decode(params)?;
    let app = context.app;
    let home = app.home.root();
    let _one_at_a_time = app.trust.one_act();
    let mut list = stored(home)?;
    let is_other = |place: &Place| name_of(place).0 != ask.name;
    let gone = list.places.iter().find(|place| !is_other(place)).cloned();
    let gone = gone.ok_or_else(missing)?;
    list.places.retain(is_other);
    Settings::new(home, NAME)
        .write(&list)
        .map_err(store_failed)?;
    fsx::remove_file_if_exists(&key_file(home, name_of(&gone))).map_err(store_failed)?;
    Ok(json!({"name": ask.name}))
}

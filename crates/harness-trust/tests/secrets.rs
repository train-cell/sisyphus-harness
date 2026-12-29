//! Secrets go in and never come out. No test here calls the store of the system: it is only compiled.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_trust::Code;
use harness_trust::redact::Redactor;
use harness_trust::secrets::{
    Cost, MemoryStore, OsStore, Secret, SecretName, SecretStatus, SecretStore, VaultStore,
    proxy_password, redactor,
};
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::PathBuf;

fn secret(text: &str) -> Secret {
    Secret::new(text.as_bytes().to_vec()).unwrap()
}

fn name(text: &str) -> SecretName {
    SecretName::new(text).unwrap()
}

/// Put together at run time.
fn value(number: usize) -> String {
    ["sk", "test", &number.to_string(), "Zx81QvLm2Rk09pTqWe"].join("-")
}

struct Place {
    _folder: tempfile::TempDir,
    path: PathBuf,
}

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("home/secrets/vault.enc");
    Place {
        _folder: folder,
        path,
    }
}

impl Place {
    fn open(&self, passphrase: &str) -> harness_trust::Result<VaultStore> {
        VaultStore::open_with(&self.path, &secret(passphrase), Cost::LOWEST)
    }
}

const PASSPHRASE: &str = "μια μακριά φράση";

/// A store gives nothing back, so the redactor shows what is in it: it hides exactly the stored values.
fn holds(store: &dyn SecretStore, key: &str, value: &str) -> bool {
    let known = redactor(store, &[name(key)]).unwrap();
    known.text(&format!("<{value}>")) == "<***>"
}

fn every_store(store: &dyn SecretStore) {
    let (one, two) = (name("openrouter"), name("local-server.key_2"));
    assert_eq!(store.status(&one).unwrap(), SecretStatus::Missing);
    assert!(!store.delete(&one).unwrap());
    store.set(&one, secret(&value(1))).unwrap();
    store.set(&two, secret("κωδικός με κενό")).unwrap();
    assert_eq!(store.status(&one).unwrap(), SecretStatus::Present);
    assert!(
        holds(store, "openrouter", &value(1))
            && holds(store, "local-server.key_2", "κωδικός με κενό")
    );
    store.set(&one, secret(&value(2))).unwrap();
    assert!(
        holds(store, "openrouter", &value(2)) && !holds(store, "openrouter", "κωδικός με κενό")
    );
    assert!(store.delete(&one).unwrap());
    assert_eq!(store.status(&one).unwrap(), SecretStatus::Missing);
    assert_eq!(store.status(&two).unwrap(), SecretStatus::Present);
    assert_eq!(
        redactor(store, &[one]).unwrap_err().code(),
        Code::SecretMissing
    );
    // Nothing that can be printed has a value in it.
    let printed = format!("{store:?} {:?}", redactor(store, &[two]).unwrap());
    assert!(
        !printed.contains("κωδικός") && !printed.contains("Zx81"),
        "{printed}"
    );
}

#[test]
fn a_store_keeps_changes_and_removes_secrets() {
    every_store(&MemoryStore::default());
    let place = place();
    every_store(&place.open(PASSPHRASE).unwrap());
}

#[test]
fn a_status_says_present_or_missing_and_nothing_else() {
    let store = MemoryStore::default();
    store.set(&name("a"), secret(&value(1))).unwrap();
    assert_eq!(
        serde_json::to_string(&store.status(&name("a")).unwrap()).unwrap(),
        "\"present\""
    );
    assert_eq!(
        serde_json::to_string(&store.status(&name("b")).unwrap()).unwrap(),
        "\"missing\""
    );
}

#[test]
fn names_are_plain() {
    for wrong in [
        "",
        "A",
        "a b",
        "a/b",
        "../a",
        ".a",
        "κλειδί",
        "a\n",
        "-a",
        &"a".repeat(65),
    ] {
        assert_eq!(
            SecretName::new(wrong).unwrap_err().code(),
            Code::InvalidInput,
            "{wrong:?}"
        );
    }
    assert_eq!(name("a.b-c_1").as_str(), "a.b-c_1");
}

#[test]
fn a_vault_is_there_again_after_it_was_opened_again() {
    let place = place();
    let vault = place.open(PASSPHRASE).unwrap();
    assert!(!place.path.exists());
    vault.set(&name("a"), secret(&value(1))).unwrap();
    drop(vault);
    let vault = place.open(PASSPHRASE).unwrap();
    assert!(holds(&vault, "a", &value(1)));
    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&place.path), 0o600);
    assert_eq!(mode(place.path.parent().unwrap()), 0o700);
    // Only the vault and its lock are left in the folder, and nothing of a write that is over.
    let mut names: Vec<_> = fs::read_dir(place.path.parent().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["vault.enc", "vault.lock"]);
}

#[test]
fn a_vault_file_has_no_plain_text() {
    let place = place();
    let vault = place.open(PASSPHRASE).unwrap();
    vault.set(&name("openrouter"), secret(&value(1))).unwrap();
    let first = fs::read_to_string(&place.path).unwrap();
    let known = Redactor::new([
        &secret(&value(1)),
        &secret(PASSPHRASE),
        &secret("openrouter"),
    ]);
    assert_eq!(known.text(&first), first);
    // The same content is another file each time, because no nonce is used twice.
    vault.set(&name("openrouter"), secret(&value(1))).unwrap();
    let second = fs::read_to_string(&place.path).unwrap();
    let field = |text: &str, name: &str| {
        serde_json::from_str::<serde_json::Value>(text).unwrap()[name]
            .as_str()
            .unwrap()
            .to_owned()
    };
    assert_ne!(field(&first, "nonce"), field(&second, "nonce"));
    assert_ne!(field(&first, "data"), field(&second, "data"));
}

#[test]
fn a_wrong_passphrase_opens_nothing() {
    let place = place();
    place
        .open(PASSPHRASE)
        .unwrap()
        .set(&name("a"), secret(&value(1)))
        .unwrap();
    let before = fs::read(&place.path).unwrap();
    for wrong in ["μια μακριά φράσα", "another passphrase"] {
        let error = place.open(wrong).unwrap_err();
        assert_eq!(error.code(), Code::VaultLocked);
        assert!(!error.to_string().contains(wrong));
    }
    assert_eq!(fs::read(&place.path).unwrap(), before);
}

#[test]
fn a_changed_file_is_refused_at_every_place() {
    let place = place();
    let vault = place.open(PASSPHRASE).unwrap();
    vault.set(&name("a"), secret(&value(1))).unwrap();
    let good = fs::read(&place.path).unwrap();
    // The open vault has its key already, so each try is quick.
    for at in 0..good.len() {
        let mut bad = good.clone();
        bad[at] ^= 1;
        fs::write(&place.path, &bad).unwrap();
        let error = vault.status(&name("a")).unwrap_err();
        assert!(
            matches!(error.code(), Code::VaultLocked | Code::SecretStore),
            "{at}: {error}"
        );
    }
    for bad in [
        &b""[..],
        b"{}",
        &good[..good.len() - 1],
        &good[..good.len() / 2],
    ] {
        fs::write(&place.path, bad).unwrap();
        assert!(vault.status(&name("a")).is_err() && place.open(PASSPHRASE).is_err());
        // A damaged vault is never taken for an empty one and written over.
        assert!(vault.set(&name("b"), secret(&value(2))).is_err());
        assert_eq!(fs::read(&place.path).unwrap(), bad);
    }
    fs::write(&place.path, &good).unwrap();
    assert!(holds(&vault, "a", &value(1)));
}

#[test]
fn a_file_cannot_ask_for_a_weak_or_an_endless_key() {
    let place = place();
    place
        .open(PASSPHRASE)
        .unwrap()
        .set(&name("a"), secret(&value(1)))
        .unwrap();
    let good: serde_json::Value = serde_json::from_slice(&fs::read(&place.path).unwrap()).unwrap();
    for (field, number) in [
        ("memory_kib", 8),
        ("memory_kib", 1 << 30),
        ("passes", 1),
        ("passes", 1 << 20),
        ("lanes", 0),
        ("lanes", 200),
    ] {
        let mut bad = good.clone();
        bad["kdf"][field] = number.into();
        fs::write(&place.path, bad.to_string()).unwrap();
        let start = std::time::Instant::now();
        assert_eq!(
            place.open(PASSPHRASE).unwrap_err().code(),
            Code::SecretStore,
            "{field} {number}"
        );
        assert!(start.elapsed().as_millis() < 200);
    }
}

#[test]
fn a_vault_that_others_can_read_or_that_is_a_link_is_refused() {
    let place = place();
    let vault = place.open(PASSPHRASE).unwrap();
    vault.set(&name("a"), secret(&value(1))).unwrap();
    for mode in [0o640, 0o604, 0o666] {
        fs::set_permissions(&place.path, fs::Permissions::from_mode(mode)).unwrap();
        assert_eq!(
            vault.status(&name("a")).unwrap_err().code(),
            Code::SecretStore,
            "{mode:o}"
        );
        assert_eq!(
            place.open(PASSPHRASE).unwrap_err().code(),
            Code::SecretStore,
            "{mode:o}"
        );
    }
    fs::set_permissions(&place.path, fs::Permissions::from_mode(0o600)).unwrap();
    let other = place.path.with_file_name("other");
    fs::rename(&place.path, &other).unwrap();
    symlink(&other, &place.path).unwrap();
    assert_eq!(
        vault.status(&name("a")).unwrap_err().code(),
        Code::SecretStore
    );
    assert_eq!(
        vault.set(&name("b"), secret(&value(2))).unwrap_err().code(),
        Code::SecretStore
    );
}

#[test]
fn two_programs_lose_nothing() {
    let place = place();
    place
        .open(PASSPHRASE)
        .unwrap()
        .set(&name("first"), secret(&value(0)))
        .unwrap();
    std::thread::scope(|threads| {
        for program in 0..4 {
            let vault = place.open(PASSPHRASE).unwrap();
            threads.spawn(move || {
                for number in 0..10 {
                    vault
                        .set(
                            &name(&format!("p{program}.{number}")),
                            secret(&value(number)),
                        )
                        .unwrap();
                }
            });
        }
    });
    let vault = place.open(PASSPHRASE).unwrap();
    for program in 0..4 {
        for number in 0..10 {
            assert_eq!(
                vault
                    .status(&name(&format!("p{program}.{number}")))
                    .unwrap(),
                SecretStatus::Present
            );
        }
    }
}

#[test]
fn a_vault_with_another_key_is_not_written_over() {
    let place = place();
    let (one, two) = (
        place.open(PASSPHRASE).unwrap(),
        place.open("another passphrase").unwrap(),
    );
    one.set(&name("a"), secret(&value(1))).unwrap();
    assert_eq!(
        two.set(&name("b"), secret(&value(2))).unwrap_err().code(),
        Code::VaultLocked
    );
    assert!(holds(&one, "a", &value(1)));
}

#[test]
fn a_write_that_fails_leaves_the_old_vault() {
    let place = place();
    let vault = place.open(PASSPHRASE).unwrap();
    vault.set(&name("a"), secret(&value(1))).unwrap();
    let folder = place.path.parent().unwrap();
    fs::set_permissions(folder, fs::Permissions::from_mode(0o500)).unwrap();
    let error = vault.set(&name("b"), secret(&value(2))).unwrap_err();
    fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(error.code(), Code::SecretStore);
    assert!(holds(&vault, "a", &value(1)));
    assert_eq!(vault.status(&name("b")).unwrap(), SecretStatus::Missing);
}

#[test]
fn a_vault_never_grows_so_large_that_it_cannot_be_read() {
    let place = place();
    let vault = place.open(PASSPHRASE).unwrap();
    let stored = (0..100)
        .take_while(|number| {
            vault
                .set(&name(&format!("k{number}")), secret(&"x".repeat(64 * 1024)))
                .is_ok()
        })
        .count();
    assert!((8..16).contains(&stored), "{stored}");
    assert_eq!(vault.status(&name("k0")).unwrap(), SecretStatus::Present);
    assert_eq!(
        vault.status(&name(&format!("k{stored}"))).unwrap(),
        SecretStatus::Missing
    );
}

/// The store of the system belongs to the person at this machine. The types fit, and nothing here calls it.
#[test]
fn the_store_of_the_system_is_compiled_and_not_called() {
    fn is_store<S: SecretStore + Send + Sync + 'static>(_: fn() -> S) {}
    is_store(OsStore::new);
    assert_eq!(OsStore::SERVICE, harness_protocol::brand::BUNDLE_ID);
}

/// The clearing itself cannot be seen from safe code. The types that do it are fixed here.
#[test]
fn secrets_are_cleared_when_they_are_dropped() {
    const fn clears<T: zeroize::ZeroizeOnDrop>() {}
    clears::<Secret>();
    clears::<VaultStore>();
}

#[test]
fn the_password_of_a_proxy_is_the_stored_one_and_a_missing_one_is_no_empty_one() {
    let store = MemoryStore::default();
    store.set(&name("corp-proxy"), secret(&value(1))).unwrap();
    let is_it = proxy_password(&store, &name("corp-proxy"), |given| given == value(1));
    assert!(is_it.unwrap());
    let mut was_asked = false;
    let missing = proxy_password(&store, &name("another"), |_| was_asked = true).unwrap_err();
    assert_eq!(missing.code(), Code::SecretMissing);
    assert!(!was_asked);
}

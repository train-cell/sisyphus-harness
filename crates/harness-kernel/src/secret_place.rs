//! Where this kernel keeps secrets (plan Appendix B, "Secrets"): the store of the system, or the encrypted file below
//! `$APP_HOME/secrets/` with a passphrase from a private file. A debug build keeps them in memory unless it is told otherwise,
//! so no test can reach the keychain of whoever runs it.

use harness_store::fsx;
#[cfg(debug_assertions)]
use harness_trust::secrets::MemoryStore;
use harness_trust::secrets::broker::{
    NewSignIn, ServerDoor, ServerReceipt, ServerRequest, Shown, SignedIn, Transport, secrets_of,
};
use harness_trust::secrets::{
    Fetched, KeyCommand, OsStore, Secret, SecretName, SecretStatus, SecretStore, VaultStore,
};
use harness_trust::{Code, Result, TrustError};
use nix::fcntl::OFlag;
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

/// A store as the command line names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Kind {
    /// The keychain of macOS or the Secret Service of Linux.
    System,
    /// The encrypted file, for a computer without the first one.
    Vault,
    /// Nothing is kept after the kernel ends. A release does not have it, so nobody can ask for it there.
    #[cfg(debug_assertions)]
    Memory,
}

impl Kind {
    /// The store of a kernel that is not told which one.
    #[must_use]
    pub const fn of_this_build() -> Self {
        #[cfg(debug_assertions)]
        return Self::Memory;
        #[cfg(not(debug_assertions))]
        Self::System
    }
}

/// The place that was chosen at the start. It is opened when it is needed first, because a keychain may ask a person.
#[derive(Debug)]
pub struct SecretPlace {
    kind: Kind,
    passphrase_file: Option<PathBuf>,
    folder: PathBuf,
    opened: Mutex<Option<Arc<dyn SecretStore>>>,
    /// What the programs of the owner have printed.
    fetched: Arc<Fetched>,
    /// The way to the servers of tools at which the owner has signed in.
    door: ServerDoor,
}

/// The names of the secrets that this kernel has stored. The stores cannot list them, and the output of a command is only
/// clean when it was compared with every one. A name is no secret.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Names {
    names: Vec<String>,
}

impl Names {
    fn has(&self, name: &SecretName) -> bool {
        self.names.iter().any(|known| known == name.as_str())
    }
}

/// Where the owner has signed in. The tokens are in the store.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SignIns {
    servers: Vec<SignedIn>,
}

const LONGEST_FILE: u64 = 64 * 1024;

fn refused(code: Code, why: &str) -> TrustError {
    TrustError::new(code, why)
}

/// A small file that only this user can read or change, or nothing when it is not there.
fn private_text(path: &Path) -> Result<Option<Vec<u8>>> {
    let bad = || {
        refused(
            Code::SecretStore,
            "a file beside the secrets is not private",
        )
    };
    let opened = OpenOptions::new()
        .read(true)
        .custom_flags((OFlag::O_NOFOLLOW | OFlag::O_NONBLOCK).bits())
        .open(path);
    let file = match opened {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(bad()),
    };
    let meta = file.metadata().map_err(|_| bad())?;
    let is_private = meta.is_file()
        && meta.uid() == nix::unistd::getuid().as_raw()
        && meta.mode() & 0o077 == 0
        && meta.len() <= LONGEST_FILE;
    if !is_private {
        return Err(bad());
    }
    let mut text = Vec::new();
    file.take(LONGEST_FILE)
        .read_to_end(&mut text)
        .map_err(|_| bad())?;
    Ok(Some(text))
}

impl SecretPlace {
    #[must_use]
    pub fn new(folder: PathBuf, kind: Kind, passphrase_file: Option<PathBuf>) -> Self {
        Self {
            kind,
            passphrase_file,
            folder,
            opened: Mutex::new(None),
            fetched: Arc::default(),
            door: ServerDoor::default(),
        }
    }

    #[must_use]
    pub const fn kind(&self) -> Kind {
        self.kind
    }

    pub fn open(&self) -> Result<Arc<dyn SecretStore>> {
        let mut opened = self.opened.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(store) = opened.as_ref() {
            return Ok(Arc::clone(store));
        }
        let store: Arc<dyn SecretStore> = match self.kind {
            #[cfg(debug_assertions)]
            Kind::Memory => Arc::new(MemoryStore::default()),
            Kind::System if OsStore::is_there() => Arc::new(OsStore::new()),
            Kind::System => {
                return Err(refused(
                    Code::SecretStore,
                    "this computer has no store for secrets; start the kernel with --secret-store vault",
                ));
            }
            Kind::Vault => Arc::new(self.vault()?),
        };
        *opened = Some(Arc::clone(&store));
        Ok(store)
    }

    fn vault(&self) -> Result<VaultStore> {
        let missing = || {
            refused(
                Code::VaultLocked,
                "the vault needs a private file with its passphrase (--vault-passphrase-file)",
            )
        };
        let path = self.passphrase_file.as_deref().ok_or_else(missing)?;
        let mut text = private_text(path)?.ok_or_else(missing)?;
        while text
            .last()
            .is_some_and(|byte| matches!(byte, b'\n' | b'\r'))
        {
            text.pop();
        }
        VaultStore::open(&self.folder.join("vault.enc"), &Secret::new(text)?)
    }

    fn names_file(&self) -> PathBuf {
        self.folder.join("names.json")
    }

    fn names(&self) -> Result<Names> {
        let damaged = || {
            refused(
                Code::SecretStore,
                "the list of the names of the secrets is damaged",
            )
        };
        match private_text(&self.names_file())? {
            None => Ok(Names::default()),
            Some(text) => serde_json::from_slice(&text).map_err(|_| damaged()),
        }
    }

    /// Stores a secret. Its name is written down first: a name too many does no harm, and a missing one would let the secret
    /// through in the output of a command.
    pub fn set(&self, name: &SecretName, secret: Secret) -> Result<()> {
        let store = self.open()?;
        self.write_down(name)?;
        store.set(name, secret)?;
        // One name has one key: from now on it is this one, and no program is asked.
        self.fetched.forget(name);
        KeyCommand::drop_of(store.as_ref(), name).map(|_| ())
    }

    /// What a program prints now for a key of this name. It can wait for a person, so nobody may hold a lock meanwhile.
    pub fn try_out(&self, name: &SecretName, command: &KeyCommand) -> Result<Secret> {
        self.fetched.try_out(name, command)
    }

    /// Stores the words of a program that prints this key, and has printed one now.
    pub fn set_command(
        &self,
        name: &SecretName,
        command: &KeyCommand,
        printed: Secret,
    ) -> Result<()> {
        self.fetched
            .set(self.open()?.as_ref(), name, command, printed)
    }

    /// Forgets a key, and the program that prints it. The answer says whether there was one of them.
    pub fn delete(&self, name: &SecretName) -> Result<bool> {
        let store = self.open()?;
        self.fetched.forget(name);
        let had_command = KeyCommand::drop_of(store.as_ref(), name)?;
        Ok(store.delete(name)? || had_command)
    }

    /// Whether a program of the owner prints this key. It is not asked here.
    pub fn has_command(&self, name: &SecretName) -> Result<bool> {
        Ok(KeyCommand::of(self.open()?.as_ref(), name)?.is_some())
    }

    /// The store for a request to a provider, with the key of this name. A program prints it when the owner has said so, and with `may_run`
    /// false none starts. It is asked when the request is sent, because it can wait for a person. `closed`: the folders in which a model can
    /// write. It is asked for them only when there is a program.
    pub fn open_for_request(
        &self,
        name: &SecretName,
        may_run: bool,
        closed: &dyn Fn() -> Result<Vec<PathBuf>>,
    ) -> Result<Arc<dyn SecretStore>> {
        self.fetched
            .store_for(self.open_for(name)?, name, may_run, closed)
    }

    /// The keys that programs have printed to this kernel. They stand in no store, and no text may show them either.
    pub fn printed(&self) -> Result<Vec<Secret>> {
        self.fetched.secrets()
    }

    /// Keeps the sign-in of the owner at a server. Where it counts is written down first, as the name of a key is.
    pub fn sign_in(&self, given: NewSignIn, now_ms: i64) -> Result<SignedIn> {
        let at = given.check()?;
        let store = self.open()?;
        self.change_sign_ins(|known| {
            known.retain(|one| !one.is_at(&at.server, &at.resource));
            known.push(at);
        })?;
        self.door.sign_in(store.as_ref(), given, now_ms)
    }

    /// Forgets the tokens of a server. The answer says whether there were any.
    pub fn sign_out(&self, server: &str, resource: &str) -> Result<bool> {
        let had_tokens = self
            .door
            .sign_out(self.open()?.as_ref(), server, resource)?;
        self.change_sign_ins(|known| {
            known.retain(|one| !one.is_at(server, resource));
        })?;
        Ok(had_tokens)
    }

    /// Where the owner has signed in, by the order in time.
    pub fn sign_ins(&self) -> Result<Vec<SignedIn>> {
        let damaged = || refused(Code::SecretStore, "the list of the sign-ins is damaged");
        match private_text(&self.sign_ins_file())? {
            None => Ok(Vec::new()),
            Some(text) => serde_json::from_slice::<SignIns>(&text)
                .map(|known| known.servers)
                .map_err(|_| damaged()),
        }
    }

    /// The tokens of every sign-in, as they are now. No text may show them.
    pub fn tokens(&self) -> Result<Vec<Secret>> {
        let mut found = Vec::new();
        for at in self.sign_ins()? {
            found.extend(secrets_of(self.open()?.as_ref(), &at)?);
        }
        Ok(found)
    }

    /// Sends a message of a run to its server with the token. The store of the system is one for all homes of a person, so another home can have
    /// signed in there. That is no sign-in of this one: nobody could see it here, and its tokens would be taken out of no text.
    pub fn send_message(
        &self,
        request: &ServerRequest,
        transport: &dyn Transport,
        now_ms: i64,
        show: &mut dyn FnMut(Shown) -> Result<()>,
    ) -> Result<ServerReceipt> {
        let is_known = |one: &SignedIn| one.is_at(&request.server, &request.resource);
        if !self.sign_ins()?.iter().any(is_known) {
            return Err(refused(
                Code::SignInNeeded,
                "nobody has signed in at this server",
            ));
        }
        self.door
            .send(self.open()?.as_ref(), request, transport, now_ms, show)
    }

    fn sign_ins_file(&self) -> PathBuf {
        self.folder.join("servers.json")
    }

    fn change_sign_ins(&self, change: impl FnOnce(&mut Vec<SignedIn>)) -> Result<()> {
        let _one_at_a_time = self.opened.lock().unwrap_or_else(PoisonError::into_inner);
        let mut servers = self.sign_ins()?;
        let before = servers.clone();
        change(&mut servers);
        if servers == before {
            return Ok(());
        }
        let text = serde_json::to_vec(&SignIns { servers })
            .map_err(|_| refused(Code::Internal, "the list of the sign-ins cannot be written"))?;
        // A longer one could not be read again.
        if text.len() as u64 > LONGEST_FILE {
            return Err(refused(
                Code::InvalidInput,
                "you have signed in at as many servers as this program keeps. Sign out at one of them first",
            ));
        }
        fsx::atomic_write(&self.sign_ins_file(), &text, fsx::PRIVATE_FILE).map_err(|_| {
            refused(
                Code::SecretStore,
                "the list of the sign-ins cannot be written",
            )
        })
    }

    /// The store, for whoever uses this secret now. The store of the system is one for all homes of a person, so another home can have
    /// stored it, and from now on its name stands here too. A name without a secret is not written down: the list has an end. The store can
    /// wait for a person who unlocks it, so nobody holds the lock while it is asked: requests that need no secret go on.
    pub fn open_for(&self, name: &SecretName) -> Result<Arc<dyn SecretStore>> {
        let store = self.open()?;
        if !self.names()?.has(name) && store.status(name)? == SecretStatus::Present {
            self.write_down(name)?;
        }
        Ok(store)
    }

    fn write_down(&self, name: &SecretName) -> Result<()> {
        let _one_at_a_time = self.opened.lock().unwrap_or_else(PoisonError::into_inner);
        let mut names = self.names()?;
        if names.has(name) {
            return Ok(());
        }
        names.names.push(name.as_str().to_owned());
        let text = serde_json::to_vec(&names)
            .map_err(|_| refused(Code::Internal, "the names cannot be written"))?;
        fsx::atomic_write(&self.names_file(), &text, fsx::PRIVATE_FILE)
            .map_err(|_| refused(Code::SecretStore, "the names cannot be written"))
    }

    /// Every secret that is stored now, by name.
    pub fn stored(&self) -> Result<Vec<SecretName>> {
        let names = self.names()?.names;
        if names.is_empty() {
            return Ok(Vec::new());
        }
        let store = self.open()?;
        let mut found = Vec::new();
        for name in &names {
            let name = SecretName::new(name)?;
            if store.status(&name)? == SecretStatus::Present {
                found.push(name);
            }
        }
        Ok(found)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use harness_trust::secrets::Inside;
    use harness_trust::secrets::broker::{Event, Sealed, Way};
    use std::sync::mpsc::{Receiver, Sender, channel};
    use std::time::Duration;

    #[derive(Debug)]
    struct Locked {
        asks: Mutex<Sender<()>>,
        answered: Mutex<Receiver<()>>,
        behind: MemoryStore,
    }

    // stands in: a keychain that is locked. It asks the person, and it answers when they have typed their password.
    impl SecretStore for Locked {
        fn set(&self, name: &SecretName, secret: Secret) -> Result<()> {
            self.behind.set(name, secret)
        }

        fn delete(&self, name: &SecretName) -> Result<bool> {
            self.behind.delete(name)
        }

        fn read(&self, name: &SecretName, inside: &Inside) -> Result<Option<Secret>> {
            self.asks.lock().unwrap().send(()).unwrap();
            self.answered.lock().unwrap().recv().unwrap();
            self.behind.read(name, inside)
        }
    }

    #[test]
    fn a_kernel_of_a_test_that_is_told_nothing_leaves_the_keychain_of_the_person_alone() {
        assert_eq!(Kind::of_this_build(), Kind::Memory);
    }

    struct Net(Mutex<usize>);

    // stands in: every server on the net. It counts what arrives, and answers that all is well.
    impl Transport for Net {
        fn send(
            &self,
            _request: &Sealed<'_>,
            answer: &mut dyn FnMut(Event<'_>) -> Result<()>,
        ) -> Result<()> {
            *self.0.lock().unwrap() += 1;
            let (status, headers) = (200, &[][..]);
            answer(Event::Head { status, headers })
        }
    }

    #[test]
    fn a_sign_in_of_another_home_with_the_same_store_is_none_of_this_one() {
        let store: Arc<dyn SecretStore> = Arc::new(MemoryStore::default());
        let homes = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
        let [first, second] = homes.each_ref().map(|home| {
            let place = SecretPlace::new(home.path().to_owned(), Kind::Memory, None);
            *place.opened.lock().unwrap() = Some(Arc::clone(&store));
            place
        });
        let token = ["tok", "first", "Zx81QvLm2Rk09pTqWe"].join("-");
        let given = serde_json::json!({
            "server": "tickets", "resource": "https://mcp.example.com/mcp", "issuer": "https://login.example.com",
            "token_endpoint": "https://login.example.com/token", "client_id": "a", "access_token": token,
        });
        let sign_in = |place: &SecretPlace| {
            let given = serde_json::from_value(given.clone()).unwrap();
            place.sign_in(given, 0).unwrap();
        };
        sign_in(&first);
        let request = ServerRequest {
            server: "tickets".into(),
            resource: "https://mcp.example.com/mcp".into(),
            way: Way::Get,
            headers: Vec::new(),
            body: String::new(),
            stays_here: false,
        };
        let net = Net(Mutex::new(0));
        let send = |place: &SecretPlace| {
            let sent = place.send_message(&request, &net, 0, &mut |_| Ok(()));
            sent.map(|receipt| receipt.status)
        };
        assert_eq!(send(&first), Ok(200));
        assert!(second.tokens().unwrap().is_empty());
        assert_eq!(send(&second).unwrap_err().code(), Code::SignInNeeded);
        assert_eq!(*net.0.lock().unwrap(), 1);
        sign_in(&second);
        assert_eq!(second.tokens().unwrap().len(), 1);
        assert_eq!(send(&second), Ok(200));
    }

    #[test]
    fn a_question_of_the_keychain_keeps_nobody_from_a_model_without_a_key() {
        let home = tempfile::tempdir().unwrap();
        let ((asks, asked), (answer, answered)) = (channel(), channel());
        let name = SecretName::new("cloud.key").unwrap();
        let store = Locked {
            asks: Mutex::new(asks),
            answered: Mutex::new(answered),
            behind: MemoryStore::default(),
        };
        let secret = Secret::new(b"a-word-for-this-test".to_vec()).unwrap();
        store.set(&name, secret).unwrap();
        let place = Arc::new(SecretPlace::new(home.path().to_owned(), Kind::Memory, None));
        *place.opened.lock().unwrap() = Some(Arc::new(store));

        let first = Arc::clone(&place);
        let user = std::thread::spawn(move || first.open_for(&name).map(|_| ()));
        asked.recv().unwrap();
        let (says, said) = channel();
        let second = Arc::clone(&place);
        let other = std::thread::spawn(move || says.send(second.open().is_ok()).unwrap());
        let came = said.recv_timeout(Duration::from_secs(5));

        answer.send(()).unwrap();
        user.join().unwrap().unwrap();
        other.join().unwrap();
        assert_eq!(came, Ok(true));
        assert_eq!(place.names().unwrap().names, ["cloud.key"]);
    }
}

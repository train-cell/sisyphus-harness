//! `$APP_HOME/config/mcp.json`: the servers of tools of the owner, as far as one of them gets a stored key (plan M8.2, H4). It is a server with an
//! address (`key`), or a program (`keys`). The kernel reads the file itself and again for each message, so a key goes only where the owner has
//! written it, whatever a run says. No run can write there.
//! A server in a project (`.mcp.json`) is not looked at here: it can name no key, and no rule of the owner allows one of its calls.

use crate::errors::KernelError;
use harness_guards::{Fault, Settings};
use harness_trust::permission::{CommandLine, Request, host_and_port};
use harness_trust::sandbox::outside::Program;
use harness_trust::secrets::SecretName;
use harness_trust::secrets::broker::AuthHeader;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::Path;

const NAME: &str = "mcp.json";
/// Only an address on this computer begins like this. The door takes no other one without encryption.
pub const OPEN: &str = "http://";

/// The name of a stored key and the header in which it goes: in the file of the owner, and in what a run says that its person was asked.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NamedKey {
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    header: Option<String>,
}

/// A key for one address. Its value is not in here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddressKey {
    pub name: SecretName,
    pub header: AuthHeader,
}

/// The command of a server, its variables, and which of them get a key: each with the name of the key.
#[derive(Deserialize)]
struct ProgramEntry {
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
    keys: BTreeMap<String, String>,
}

/// Other clients write members of their own into such a file, so only what counts here is looked at.
#[derive(Deserialize)]
struct ServersFile {
    #[serde(default, rename = "mcpServers")]
    servers: Map<String, Value>,
}

/// It never says what stands in the file: somebody could have written the key itself there.
fn invalid(why: &str) -> KernelError {
    let text = format!("config/{NAME} does not count for a server with a key: {why}");
    KernelError::new(-32005, "ERR_SETTINGS_INVALID", text)
}

/// What a run asks for and the owner has not written. It does not say what stands there instead.
pub fn not_so() -> KernelError {
    let text = "your file with servers does not give this key to this server in this way, so nothing was sent. If you have changed it, begin anew: then you are asked again";
    KernelError::new(-32001, "ERR_DENIED", text)
}

impl NamedKey {
    fn read(&self) -> Result<AddressKey, &'static str> {
        let name = SecretName::new(&self.name)
            .map_err(|_| "key.name is the NAME of a stored key, and never the key itself")?;
        let header = AuthHeader::for_server(self.header.as_deref())
            .map_err(|_| "key.header is no header for a key")?;
        Ok(AddressKey { name, header })
    }
}

/// The entry of a server that is switched on.
fn entry(home: &Path, server: &str) -> Result<Value, KernelError> {
    let mut file: ServersFile = match Settings::new(home, NAME).read() {
        Ok(file) => file,
        Err(Fault::Missing) => return Err(not_so()),
        Err(fault) => return Err(invalid(fault.as_str())),
    };
    file.servers
        .remove(server)
        .filter(|entry| entry.get("enabled") != Some(&Value::Bool(false)))
        .ok_or_else(not_so)
}

/// The program of this server with the names of its keys, when the owner has named any.
pub fn program_of(home: &Path, server: &str) -> Result<Program, KernelError> {
    let entry = entry(home, server)?;
    if entry
        .get("keys")
        .is_none_or(|keys| *keys == Value::Object(Map::new()))
    {
        return Err(not_so());
    }
    let ProgramEntry {
        command,
        args,
        env,
        keys,
    } = serde_json::from_value(entry)
        .map_err(|_| invalid("a program has a command, args, env and keys, all of them texts"))?;
    let named = |(variable, name): (String, String)| Some((variable, SecretName::new(&name).ok()?));
    let keys = keys
        .into_iter()
        .map(named)
        .collect::<Option<_>>()
        .ok_or_else(|| {
            invalid("keys has the NAME of a stored key for each variable, and never the key itself")
        })?;
    let argv = std::iter::once(command).chain(args).collect();
    Program::new(argv, env, keys).map_err(invalid)
}

/// The key that the owner has named for this server at this address, when it is the one about which the person of the run was asked.
pub fn key_for(
    home: &Path,
    (server, resource): (&str, &str),
    asked: &NamedKey,
) -> Result<AddressKey, KernelError> {
    let mut entry = entry(home, server)?;
    let is_there = entry.get("url").and_then(Value::as_str) == Some(resource);
    let named = entry.get_mut("key").map(Value::take);
    let (true, Some(named)) = (is_there, named) else {
        return Err(not_so());
    };
    let named: NamedKey =
        serde_json::from_value(named).map_err(|_| invalid("key has a name and a header"))?;
    let key = named.read().map_err(invalid)?;
    match asked.read() {
        Ok(asked) if asked == key => Ok(key),
        _ => Err(not_so()),
    }
}

/// The host and the port of an address, as the rules are asked about them. An address without a port has that of its kind.
pub fn target_of(address: &str) -> String {
    let rest = address.split_once("://").map_or(address, |(_, rest)| rest);
    let host = rest.split('/').next().unwrap_or_default();
    // The colons in brackets are those of a number.
    let has_port = host.rsplit(']').next().is_some_and(|end| end.contains(':'));
    if has_port || !address.starts_with(OPEN) {
        return host.to_owned();
    }
    format!("{host}:80")
}

/// Whether the run has the server of this call from the file of the owner, and that file has it with the command or the host that the request has. A file
/// that cannot be read names none.
pub fn names(home: &Path, request: &Request) -> bool {
    let Some(entry) = request
        .tool
        .as_ref()
        .filter(|call| call.is_own)
        .and_then(|call| entry(home, &call.server).ok())
    else {
        return false;
    };
    let is_command = |argv: &[String]| {
        let words = entry.get("args").and_then(Value::as_array);
        let words = words.into_iter().flatten().map(Value::as_str);
        std::iter::once(entry.get("command").and_then(Value::as_str))
            .chain(words)
            .eq(argv.iter().map(|word| Some(word.as_str())))
    };
    let is_host = |target: &str| {
        let address = entry.get("url").and_then(Value::as_str);
        let named = address.and_then(|address| host_and_port(&target_of(address)));
        named.is_some() && named == host_and_port(target)
    };
    match (&request.command, &request.target) {
        (Some(CommandLine::Argv(argv)), _) => is_command(argv),
        (None, Some(target)) => is_host(target),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{names, target_of};
    use harness_trust::permission::Request;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn the_rules_are_asked_about_the_host_and_the_port_that_are_reached() {
        for (address, target) in [
            ("https://mcp.example.com/v1/mcp", "mcp.example.com"),
            ("https://mcp.example.com:8443", "mcp.example.com:8443"),
            ("http://127.0.0.1/mcp", "127.0.0.1:80"),
            ("http://127.0.0.1:8123/mcp", "127.0.0.1:8123"),
            ("http://[::1]/mcp", "[::1]:80"),
            ("http://[::1]:8123/mcp", "[::1]:8123"),
        ] {
            assert_eq!(target_of(address), target);
        }
    }

    /// A home whose file has these servers.
    fn home_with(servers: &serde_json::Value) -> tempfile::TempDir {
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join("config");
        std::fs::create_dir(&config).unwrap();
        let file = config.join("mcp.json");
        std::fs::write(&file, json!({"mcpServers": servers}).to_string()).unwrap();
        for (place, mode) in [(&config, 0o700), (&file, 0o600)] {
            std::fs::set_permissions(place, std::fs::Permissions::from_mode(mode)).unwrap();
        }
        home
    }

    #[test]
    fn an_entry_without_an_address_is_no_match_for_a_target_that_is_no_host() {
        let home =
            home_with(&json!({"own": {"command": "npx"}, "far": {"url": "https://a.example"}}));
        let is_named = |server: &str, target: &str| {
            let tool = json!({"server": server, "name": "x", "is_own": true, "values": {}});
            let request = json!({"permission": "network_connect", "tool_class": "mcp", "target": target, "tool": tool});
            names(home.path(), &Request::parse(&request).unwrap())
        };
        assert!(is_named("far", "a.example:443"));
        // Neither of the two is a host, and nothing is not the same as nothing.
        assert!(!is_named("own", "no host at all"));
    }

    /// The file has a list of words or a host. A line for a shell and a call that names no host are neither, whatever stands in them.
    #[test]
    fn a_line_for_a_shell_and_a_call_without_a_host_are_no_server_of_the_file() {
        let home = home_with(&json!({"own": {"command": "npx"}}));
        let is_named = |mut request: serde_json::Value| {
            request["tool_class"] = json!("mcp");
            request["tool"] = json!({"server": "own", "name": "x", "is_own": true, "values": {}});
            names(home.path(), &Request::parse(&request).unwrap())
        };
        let started =
            |command: serde_json::Value| json!({"permission": "process_exec", "command": command});
        assert!(is_named(started(json!({"argv": ["npx"]}))));
        assert!(!is_named(started(json!({"shell": "npx"}))));
        assert!(!is_named(json!({"permission": "network_connect"})));
    }
}

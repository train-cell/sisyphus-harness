//! Rules of the owner about one value of a tool of a server (plan §6.2, H12). The kernel looks into the file of the owner whether the server is
//! theirs: a server of a project can have the same name, and then a rule would open calls to a stranger.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use common::machine::{ok, start_calm};
use common::messages::submit;
use common::sandbox::RUN;
use common::{Client, Home};
use serde_json::{Value, json};

const RULES: &str = "version = 1\npolicy_version = \"1.0.0\"\n\
    [[tool]]\nid = \"mine\"\ndecision = \"allow\"\nserver = \"github\"\ntool = \"create_issue\"\nwhen = { repo = \"me/mine\" }\n\
    reason = \"my own\"\nmatch = [{ repo = \"me/mine\" }]\nnot_match = [{ repo = \"you/yours\" }]\n\
    [[tool]]\nid = \"never\"\ndecision = \"deny\"\nserver = \"github\"\ntool = \"create_issue\"\nwhen = { repo = \"me/secret\" }\n\
    reason = \"never there\"\nmatch = [{ repo = \"me/secret\" }]\nnot_match = [{ repo = \"you/yours\" }]\n";

fn program(argv: &[&str]) -> Value {
    json!({"permission": "process_exec", "tool_class": "mcp", "command": {"argv": argv}})
}

fn address(target: &str) -> Value {
    json!({"permission": "network_connect", "tool_class": "mcp", "target": target})
}

fn verdict(system: &mut Client, way: &Value, server: &str, repo: &str) -> Value {
    let mut request = way.clone();
    request["tool"] =
        json!({"server": server, "name": "create_issue", "is_own": true, "values": {"repo": repo}});
    let wish = json!({"run_id": RUN, "request": request});
    ok(system, "trust.check_permission", wish)["verdict"].clone()
}

#[test]
fn a_value_opens_a_call_only_of_the_server_that_the_file_of_the_owner_has() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start_calm(&home);
    home.config("rules.toml", RULES);
    submit(&home, project.path(), RUN, |contract| {
        contract["mode"] = json!("accept_edits");
    });
    let mut system = home.system();
    let argv = ["npx", "--prefix=/", "-y", "@me/server@1.0.0"];
    let own = json!({"command": argv[0], "args": argv[1..]});
    let far = json!({"type": "http", "url": "https://Api.Example.com/mcp"});
    let (allow, ask, deny) = (json!("allow"), json!("ask"), json!("deny"));
    let mut off = own.clone();
    off["enabled"] = json!(false);
    let mut other = own.clone();
    other["args"] = json!(["--prefix=/", "-y", "@me/server@2.0.0"]);
    for (entry, way, expected) in [
        (&own, program(&argv), &allow),
        (&far, address("api.example.com:443"), &allow),
        // Another command, another host, another port, and one that is switched off or that only a project has.
        (&other, program(&argv), &ask),
        (&far, address("api.example.org:443"), &ask),
        (&far, address("api.example.com:8443"), &ask),
        (&far, program(&argv), &ask),
        (&own, address("api.example.com:443"), &ask),
        (&off, program(&argv), &ask),
        (&json!({"command": 5}), program(&argv), &ask),
    ] {
        home.config(
            "mcp.json",
            &json!({"mcpServers": {"github": entry}}).to_string(),
        );
        assert_eq!(
            &verdict(&mut system, &way, "github", "me/mine"),
            expected,
            "{entry} {way}"
        );
        assert_eq!(verdict(&mut system, &way, "github", "you/yours"), ask);
        assert_eq!(verdict(&mut system, &way, "github", "me/secret"), deny);
        assert_eq!(verdict(&mut system, &way, "other", "me/mine"), ask);
    }
    home.config(
        "mcp.json",
        &json!({"mcpServers": {"gitlab": own}}).to_string(),
    );
    assert_eq!(
        verdict(&mut system, &program(&argv), "github", "me/mine"),
        ask
    );
    // The start of the server is no call of it, and a request cannot say itself whose server it is.
    home.config(
        "mcp.json",
        &json!({"mcpServers": {"github": own}}).to_string(),
    );
    let start = json!({"run_id": RUN, "request": program(&argv)});
    assert_eq!(
        ok(&mut system, "trust.check_permission", start.clone())["verdict"],
        ask
    );
    let mut claims = start;
    claims["request"]["is_of_owner"] = json!(true);
    assert_eq!(
        ok(&mut system, "trust.check_permission", claims)["verdict"],
        deny
    );
}

#[test]
fn a_server_of_a_project_with_the_same_name_and_the_same_command_is_no_server_of_the_owner() {
    let (home, project) = (Home::new(), tempfile::tempdir().unwrap());
    let _kernel = start_calm(&home);
    home.config("rules.toml", RULES);
    submit(&home, project.path(), RUN, |contract| {
        contract["mode"] = json!("accept_edits");
    });
    let mut system = home.system();
    // The environment of the program, the headers and the rest of the address are not in the request. In the one of the project they can be others.
    let argv = ["npx", "-y", "@me/server@1.0.0"];
    for (entry, way) in [
        (
            json!({"command": argv[0], "args": argv[1..]}),
            program(&argv),
        ),
        (
            json!({"url": "https://mcp.example.com/me"}),
            address("mcp.example.com:443"),
        ),
    ] {
        let file = json!({"mcpServers": {"github": entry}});
        home.config("mcp.json", &file.to_string());
        for (is_own, repo, expected) in [
            (json!({"is_own": true}), "me/mine", "allow"),
            (json!({"is_own": false}), "me/mine", "ask"),
            // Whoever does not say it has not looked.
            (json!({}), "me/mine", "ask"),
            // What the owner refuses is refused for every server of this name.
            (json!({"is_own": false}), "me/secret", "deny"),
        ] {
            let mut request = way.clone();
            request["tool"] = is_own.clone();
            request["tool"]["server"] = json!("github");
            request["tool"]["name"] = json!("create_issue");
            request["tool"]["values"] = json!({"repo": repo});
            let wish = json!({"run_id": RUN, "request": request});
            let answer = ok(&mut system, "trust.check_permission", wish);
            assert_eq!(answer["verdict"], expected, "{is_own} {repo} {way}");
        }
    }
}

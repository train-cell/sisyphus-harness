//! Conversations for the tests of the search over them.

use harness_ledger::Ledger;
use harness_ledger::entries::{self, EntryRecord, NewEntry};
use harness_ledger::entry_search::{self, EntryPage, EntrySearch, Scope};
use harness_ledger::question::Word;
use harness_ledger::sessions::{self, NewSession};
use harness_protocol::contracts_generated::run_generated::{RunMode, Surface};

/// A conversation of a project, on the branch `main`.
pub fn conversation(session: &str, project: Option<&str>) -> NewSession {
    NewSession {
        session_id: Some(session.into()),
        surface: Surface::Tui,
        mode: RunMode::Ask,
        model_profile: "profile-one".into(),
        project_id: project.map(str::to_owned),
        repo_root: None,
        worktree_path: None,
        git_branch: Some("main".into()),
    }
}

pub fn begin(ledger: &Ledger, session: &str, project: &str) {
    sessions::create(ledger, &conversation(session, Some(project))).unwrap();
}

/// Says something in a conversation. The entry belongs to the project of its conversation.
pub fn say(ledger: &Ledger, session: &str, turn: i64, role: &str, body: &str) -> EntryRecord {
    let entry = NewEntry {
        entry_id: None,
        session_id: session.into(),
        parent_entry_id: None,
        turn_index: turn,
        role: role.into(),
        body: body.into(),
        project_id: None,
    };
    entries::append(ledger, &entry).unwrap()
}

/// A question without any filter.
pub fn question<'a>(scope: Scope<'a>, query: &'a str, words: &'a [Word]) -> EntrySearch<'a> {
    EntrySearch {
        scope,
        session_id: None,
        except_session: None,
        may_leave: false,
        query,
        words,
        roles: &[],
        git_branch: None,
        since: None,
        until: None,
        outcome: None,
        limit: 10,
        cursor: None,
    }
}

/// These tests keep no blob store, so there is no original text.
pub fn no_text(_project: &str, _digest: &str) -> Option<String> {
    None
}

pub fn ids(page: &EntryPage) -> Vec<String> {
    page.items.iter().map(|hit| hit.entry_id.clone()).collect()
}

/// The IDs of the entries of one conversation that answer a question.
pub fn find(ledger: &Ledger, session: &str, query: &str) -> Vec<String> {
    let words = harness_ledger::question::words(query);
    let asked = EntrySearch {
        session_id: Some(session),
        ..question(Scope::Everything, query, &words)
    };
    ids(&entry_search::search(ledger, &asked, no_text).unwrap())
}

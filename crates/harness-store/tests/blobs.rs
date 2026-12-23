//! Blob files: digest, one file per content, private mode, size limit, full disk, reads, reclaim.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::PermissionsExt;

use common::{Env, options, set_mtime, sha256_hex};
use harness_protocol::contracts_generated::artifact_generated::{BlobOwnerKind, BlobRef};
use harness_protocol::contracts_generated::rpc_generated::{Id, Sha256 as DigestText};
use harness_store::{BlobIndex, Clock, ErrorCode, PutOptions, RangeRead, RetentionClass};

fn blob_files(env: &Env) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(env.root.join("blobs"))
        .expect("blob folder")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

#[test]
fn put_returns_sha256_of_the_bytes() {
    let env = Env::new();
    let bytes = "Καλημέρα κόσμε, hello world".as_bytes();
    let digest = env
        .store()
        .blobs
        .put(bytes, &options("home", 4096))
        .expect("put");
    assert_eq!(digest, sha256_hex(bytes));
    assert_eq!(env.store().blobs.get(&digest, "home").expect("get"), bytes);

    let refused = env
        .store()
        .blobs
        .put(&b"x"[..], &options("bad project!", 4096))
        .expect_err("a project ID with a space is refused");
    assert_eq!(refused.code(), ErrorCode::InvalidInput);
}

#[test]
fn same_content_twice_is_one_file() {
    let env = Env::new();
    let first = env
        .store()
        .blobs
        .put(&b"same bytes"[..], &options("home", 1024))
        .expect("first");
    let second = env
        .store()
        .blobs
        .put(&b"same bytes"[..], &options("home", 1024))
        .expect("second");
    assert_eq!(first, second);
    assert_eq!(blob_files(&env), vec![first.clone()]);
    assert_eq!(
        env.store().blobs.get(&first, "home").expect("get"),
        b"same bytes"
    );

    // Another project that stores the same bytes gets the same file, and its own right to read it.
    let other = env
        .store()
        .blobs
        .put(&b"same bytes"[..], &options("other-project", 1024))
        .expect("the second project stores the same bytes");
    assert_eq!(other, first);
    assert_eq!(blob_files(&env), vec![first.clone()], "still one file");
    assert_eq!(
        env.store()
            .blobs
            .get(&first, "other-project")
            .expect("second project reads"),
        b"same bytes"
    );
}

#[test]
fn blob_is_written_private_and_atomically() {
    let env = Env::new();
    let digest = env
        .store()
        .blobs
        .put(&b"private"[..], &options("home", 1024))
        .expect("put");
    let meta = fs::metadata(env.root.join("blobs").join(&digest)).expect("blob file");
    assert_eq!(
        meta.permissions().mode() & 0o777,
        0o600,
        "blob mode is 0600"
    );
    let leftovers: Vec<String> = blob_files(&env)
        .into_iter()
        .filter(|name| name.starts_with(".tmp-"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "no temporary file is left: {leftovers:?}"
    );
    let folder = fs::metadata(env.root.join("blobs"))
        .expect("folder")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(folder, 0o700, "the blob folder is 0700");
}

#[test]
fn size_limit_refuses_and_leaves_nothing() {
    let env = Env::new();
    let big = vec![7u8; 2000];
    let refused = env
        .store()
        .blobs
        .put(&big[..], &options("home", 1000))
        .expect_err("over the limit");
    assert_eq!(refused.code(), ErrorCode::BlobTooLarge);
    assert!(
        blob_files(&env).is_empty(),
        "nothing is left behind: {:?}",
        blob_files(&env)
    );

    let exact = env
        .store()
        .blobs
        .put(&big[..1000], &options("home", 1000))
        .expect("exactly at the limit");
    assert_eq!(exact, sha256_hex(&big[..1000]));
}

/// A writer that accepts `room` bytes and then fails the way a full disk does.
fn full_disk(room: usize) -> impl FnMut(&mut fs::File, &[u8]) -> io::Result<()> {
    let mut written = 0usize;
    move |file, chunk| {
        if written + chunk.len() > room {
            return Err(io::Error::from_raw_os_error(28));
        }
        written += chunk.len();
        file.write_all(chunk)
    }
}

#[test]
fn full_disk_leaves_no_blob_and_no_row() {
    let env = Env::new();
    let data = vec![3u8; 300_000];
    let refused = env
        .store()
        .blobs
        .put_through(&data[..], &options("home", 1 << 20), full_disk(100_000))
        .expect_err("the disk is full");
    assert_eq!(refused.code(), ErrorCode::LowDisk);
    assert!(
        blob_files(&env).is_empty(),
        "no partial blob: {:?}",
        blob_files(&env)
    );

    let digest = env
        .store()
        .blobs
        .put(&data[..], &options("home", 1 << 20))
        .expect("after space is back");
    assert_eq!(env.store().blobs.get(&digest, "home").expect("get"), data);
}

#[test]
fn get_refuses_other_project_and_damaged_blob() {
    let env = Env::new();
    let digest = env
        .store()
        .blobs
        .put(&b"private to home"[..], &options("home", 1024))
        .expect("put");

    // A project without a right to the blob gets the same answer as for a digest nobody stored.
    let stranger = env
        .store()
        .blobs
        .get(&digest, "stranger")
        .expect_err("no right to the blob");
    let unknown = env
        .store()
        .blobs
        .get(&sha256_hex(b"never stored"), "home")
        .expect_err("unknown digest");
    assert_eq!(stranger.code(), ErrorCode::NotFound);
    assert_eq!(stranger.code(), unknown.code());
    assert_eq!(
        stranger.message(),
        unknown.message(),
        "the same text, so nobody learns what others stored"
    );
    let malformed = env
        .store()
        .blobs
        .get("not-a-digest", "home")
        .expect_err("malformed digest");
    assert_eq!(malformed.code(), ErrorCode::InvalidInput);

    let path = env.root.join("blobs").join(&digest);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("writable for the test");
    fs::write(&path, b"private to HOME").expect("damage");
    let damaged = env.store().blobs.get(&digest, "home").expect_err("damaged");
    assert_eq!(damaged.code(), ErrorCode::BlobCorrupt);

    fs::remove_file(&path).expect("remove the file, keep the row");
    let missing = env
        .store()
        .blobs
        .get(&digest, "home")
        .expect_err("missing file");
    assert_eq!(missing.code(), ErrorCode::BlobCorrupt);
}

#[test]
fn fifty_megabyte_blob_round_trips_and_ranges_read() {
    let env = Env::new();
    let size = 50 * 1024 * 1024;
    let data: Vec<u8> = (0..size).map(|index| (index % 251) as u8).collect();
    let digest = env
        .store()
        .blobs
        .put(&data[..], &options("home", 64 * 1024 * 1024))
        .expect("50 MB put");
    assert_eq!(digest, sha256_hex(&data));

    let whole = env.store().blobs.get(&digest, "home").expect("50 MB get");
    assert_eq!(whole.len(), size);
    assert!(whole == data, "the bytes are the same");

    let start = 40 * 1024 * 1024;
    let RangeRead { total, bytes } = env
        .store()
        .blobs
        .read_range(&digest, "home", start as u64, 8 * 1024 * 1024)
        .expect("range");
    assert_eq!(total, size as u64);
    assert_eq!(bytes.len(), 4 * 1024 * 1024, "one read is at most 4 MiB");
    assert_eq!(bytes[..], data[start..start + bytes.len()]);

    let past_end = env
        .store()
        .blobs
        .read_range(&digest, "home", size as u64 + 1, 10)
        .expect_err("offset past the end");
    assert_eq!(past_end.code(), ErrorCode::InvalidInput);
}

#[test]
fn reclaim_keeps_referenced_and_young_blobs() {
    let env = Env::new();
    let old_unreferenced = env
        .store()
        .blobs
        .put(&b"old and unused"[..], &options("home", 1024))
        .expect("a");
    let old_referenced = env
        .store()
        .blobs
        .put(&b"old and in use"[..], &options("home", 1024))
        .expect("b");
    let reference = BlobRef {
        sha256: DigestText(old_referenced.clone()),
        owner_kind: BlobOwnerKind::Evidence,
        owner_id: Id("evidence-1".to_string()),
    };
    env.store()
        .blobs
        .add_reference(&old_referenced, &reference)
        .expect("reference");

    env.clock.advance(1000).expect("clock");
    let young = env
        .store()
        .blobs
        .put(&b"young and unused"[..], &options("home", 1024))
        .expect("c");

    let reclaimed = env.store().blobs.reclaim(500).expect("reclaim");
    assert_eq!(reclaimed, vec![old_unreferenced.clone()]);
    assert!(env.store().blobs.get(&old_unreferenced, "home").is_err());
    assert!(env.store().blobs.get(&old_referenced, "home").is_ok());
    assert!(env.store().blobs.get(&young, "home").is_ok());

    env.store()
        .blobs
        .drop_reference(&old_referenced, &reference)
        .expect("drop");
    let later = env.store().blobs.reclaim(500).expect("reclaim again");
    assert!(
        later.contains(&old_referenced),
        "an old blob without references goes: {later:?}"
    );
    assert!(!later.contains(&young), "a young blob stays");
}

fn put_as(env: &Env, bytes: &'static [u8], project: &str, retention: RetentionClass) -> String {
    let options = PutOptions {
        project,
        retention,
        limit: 1024,
    };
    env.store().blobs.put(bytes, &options).expect("put")
}

#[test]
fn same_content_from_two_projects_keeps_the_longer_retention() {
    let env = Env::new();
    let digest = put_as(&env, b"shared", "home", RetentionClass::Temporary);
    let second = put_as(&env, b"shared", "other", RetentionClass::Evidence);
    assert_eq!(second, digest);
    let row = env.index.get_blob(&digest).expect("index").expect("row");
    assert_eq!(
        row.retention,
        RetentionClass::Evidence,
        "the longer class wins"
    );
    assert_eq!(row.project_id, "home", "the row keeps the first project");

    put_as(&env, b"shared", "third", RetentionClass::Temporary);
    let row = env.index.get_blob(&digest).expect("index").expect("row");
    assert_eq!(
        row.retention,
        RetentionClass::Evidence,
        "a shorter class never shortens a blob"
    );
}

#[test]
fn dropping_one_projects_references_keeps_the_blob_for_another() {
    let env = Env::new();
    let digest = put_as(&env, b"shared by two", "home", RetentionClass::Session);
    put_as(&env, b"shared by two", "other", RetentionClass::Session);
    let reference = |owner: &str| BlobRef {
        sha256: DigestText(digest.clone()),
        owner_kind: BlobOwnerKind::Run,
        owner_id: Id(owner.to_string()),
    };
    env.store()
        .blobs
        .add_reference(&digest, &reference("run-home"))
        .expect("home reference");
    env.store()
        .blobs
        .add_reference(&digest, &reference("run-other"))
        .expect("other reference");
    env.store()
        .blobs
        .drop_reference(&digest, &reference("run-home"))
        .expect("home drops");

    env.clock.advance(10_000).expect("clock");
    let kept = env.store().blobs.reclaim(500).expect("reclaim");
    assert!(
        !kept.contains(&digest),
        "another project still references it: {kept:?}"
    );
    assert!(
        env.store().blobs.get(&digest, "other").is_ok(),
        "the other project still reads it"
    );
    assert!(
        env.store().blobs.get(&digest, "home").is_ok(),
        "the first project still reads it"
    );

    env.store()
        .blobs
        .drop_reference(&digest, &reference("run-other"))
        .expect("other drops");
    let gone = env.store().blobs.reclaim(500).expect("reclaim again");
    assert_eq!(gone, vec![digest.clone()], "unreferenced and old: removed");
}

#[test]
fn a_file_without_a_row_is_removed_after_grace_and_a_young_one_stays() {
    let env = Env::new();
    let blobs = env.root.join("blobs");
    let old_bytes = b"left behind by a crash";
    let young_bytes = b"being written just now";
    let old = sha256_hex(old_bytes);
    let young = sha256_hex(young_bytes);
    fs::write(blobs.join(&old), old_bytes).expect("orphan file");
    fs::write(blobs.join(&young), young_bytes).expect("young file");
    let now = env.clock.now_unix();
    set_mtime(&blobs.join(&old), now - 10_000);
    set_mtime(&blobs.join(&young), now);

    let reclaimed = env.store().blobs.reclaim(3_600).expect("reclaim");
    assert!(
        reclaimed.contains(&old),
        "the old orphan is removed: {reclaimed:?}"
    );
    assert!(
        !reclaimed.contains(&young),
        "a young file may still be written"
    );
    assert!(
        !blobs.join(&old).exists(),
        "the orphan is gone from the disk"
    );
    assert!(blobs.join(&young).exists(), "the young file stays");
}

const DAY: i64 = 24 * 60 * 60;
/// The grace period the kernel uses for blobs: two weeks.
const GRACE: i64 = 14 * DAY;

#[test]
fn stored_again_after_thirty_days_is_not_taken_and_an_unstored_one_is() {
    let env = Env::new();
    let stored_again = put_as(
        &env,
        b"stored again on day thirty",
        "home",
        RetentionClass::Session,
    );
    let not_again = put_as(&env, b"never stored again", "home", RetentionClass::Session);
    env.clock.advance(30 * DAY).expect("clock");
    // Storing the same content again renews the time of the last store.
    put_as(
        &env,
        b"stored again on day thirty",
        "home",
        RetentionClass::Session,
    );

    let taken = env.store().blobs.reclaim(GRACE).expect("reclaim");
    assert!(
        !taken.contains(&stored_again),
        "stored a moment ago, so its grace period restarted: {taken:?}"
    );
    assert_eq!(
        taken,
        vec![not_again],
        "only the blob nobody stored again is taken"
    );
    assert_eq!(
        env.store()
            .blobs
            .get(&stored_again, "home")
            .expect("still there"),
        b"stored again on day thirty"
    );
}

#[test]
fn evidence_and_permanent_are_never_taken_by_a_cleanup() {
    let env = Env::new();
    let version = put_as(&env, b"a version", "home", RetentionClass::Permanent);
    let evidence = put_as(&env, b"evidence", "home", RetentionClass::Evidence);
    env.clock.advance(30 * DAY).expect("clock");
    let taken = env.store().blobs.reclaim(GRACE).expect("reclaim");
    assert!(taken.is_empty(), "{taken:?}");
    for digest in [version, evidence] {
        assert!(env.store().blobs.get(&digest, "home").is_ok());
    }
}

#[test]
fn take_unreferenced_removes_rows_and_rights_together_and_returns_their_digests() {
    let env = Env::new();
    let digest = put_as(&env, b"to be taken", "home", RetentionClass::Temporary);
    let referenced = put_as(&env, b"referenced", "home", RetentionClass::Temporary);
    let reference = BlobRef {
        sha256: DigestText(referenced.clone()),
        owner_kind: BlobOwnerKind::Run,
        owner_id: Id("run-1".to_string()),
    };
    env.store()
        .blobs
        .add_reference(&referenced, &reference)
        .expect("reference");
    env.clock.advance(30 * DAY).expect("clock");

    let taken = env
        .index
        .take_unreferenced(env.clock.now_unix() - GRACE)
        .expect("take");
    assert_eq!(taken, vec![digest.clone()]);
    assert!(
        env.index.get_blob(&digest).expect("index").is_none(),
        "the row is gone"
    );
    assert!(
        !env.index.has_access(&digest, "home").expect("access"),
        "the rights go with the row"
    );
    assert!(
        env.index.get_blob(&referenced).expect("index").is_some(),
        "a referenced row stays"
    );
}

#[test]
fn several_contents_are_kept_with_one_act_or_not_at_all() {
    let env = Env::new();
    let store = env.store();
    let texts: [&[u8]; 3] = ["πρώτο".as_bytes(), b"second", "πρώτο".as_bytes()];
    let refused = store
        .blobs
        .put_all_with(&texts, &options("home", 1024), |rows| {
            assert_eq!(rows.len(), 3, "one row for each content, in order");
            assert_eq!(
                blob_files(&env).len(),
                2,
                "the files are there before the rows"
            );
            Err::<(), _>(harness_store::StoreError::new(ErrorCode::Internal, "no"))
        });
    assert_eq!(refused.unwrap_err().code(), ErrorCode::Internal);
    assert_eq!(blob_files(&env), Vec::<String>::new(), "nothing knows them");

    let known = store.blobs.put(texts[1], &options("home", 1024)).unwrap();
    let again = store
        .blobs
        .put_all_with(&texts, &options("home", 1024), |_| {
            Err::<(), _>(harness_store::StoreError::new(ErrorCode::Internal, "no"))
        });
    assert!(again.is_err());
    assert_eq!(blob_files(&env), [known], "what was there before stays");

    let large = store
        .blobs
        .put_all_with(&[b"small", &[1; 99]], &options("home", 10), |_| {
            Ok::<(), harness_store::StoreError>(())
        });
    assert_eq!(large.unwrap_err().code(), ErrorCode::BlobTooLarge);
    assert_eq!(blob_files(&env).len(), 1, "no temporary file is left");
}

/// A file that a loss of power or a person has damaged carries the name of a content that it does not hold.
#[test]
fn a_damaged_file_is_made_whole_when_its_content_comes_again() {
    let env = Env::new();
    let store = env.store();
    let text = "ολόκληρο κείμενο".as_bytes();
    let digest = store.blobs.put(text, &options("home", 1024)).unwrap();
    let path = env.root.join("blobs").join(&digest);
    for damaged in [&text[..5], &vec![b'x'; text.len()], b""] {
        fs::write(&path, damaged).unwrap();
        assert!(store.blobs.get(&digest, "home").is_err());
        store.blobs.put(text, &options("home", 1024)).unwrap();
        assert_eq!(store.blobs.get(&digest, "home").unwrap(), text);
        assert_eq!(blob_files(&env), [digest.as_str()]);
    }
}

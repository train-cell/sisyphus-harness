//! One process opens a store. A second open of the same folder is refused until the first is closed.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::sync::Arc;

use common::{Env, open_at};
use harness_store::Clock;

#[test]
fn a_second_open_is_refused_until_the_first_store_is_closed() {
    let mut env = Env::new();
    let clock: Arc<dyn Clock> = Arc::clone(&env.clock) as Arc<dyn Clock>;
    let refused = match open_at(&env.root, Arc::clone(&clock)) {
        Ok(_) => panic!("a second open of an open store must be refused"),
        Err(error) => error,
    };
    assert_eq!(refused.code().as_str(), "ERR_LOCKED");
    assert!(refused.message().contains("already open"), "{refused}");

    env.close();
    assert!(
        open_at(&env.root, clock).is_ok(),
        "once the first store is closed the folder opens again"
    );
}

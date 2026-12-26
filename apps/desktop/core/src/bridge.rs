//! The only native commands the page may call. The table is empty: the page needs none.
pub const COMMANDS: &[&str] = &[];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeError {
    NotInTable,
}

/// A call from the page is allowed only when its name is in the table, and the table is the only list.
pub fn check_call(name: &str) -> Result<(), BridgeError> {
    if COMMANDS.contains(&name) {
        Ok(())
    } else {
        Err(BridgeError::NotInTable)
    }
}

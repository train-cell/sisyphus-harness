//! Contract types shared by the kernel, the runtime and the workers.
//!
//! Generated modules end with `_generated`. Everything else is written by hand: the strict reader,
//! the validator, canonical JSON and SHA-256, the decoders and the protocol version (plan H1, H2).

pub mod canonical;
pub mod check;
pub mod contracts_generated;
pub mod decode;
pub mod error;
pub mod reader;
pub mod rules;
pub mod schema;
pub mod validate;
pub mod version;

mod brand_generated;

/// Product name, command and folders. They come from `brand.toml` only.
pub mod brand {
    pub use crate::brand_generated::*;
}

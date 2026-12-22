//! Contract types shared by the kernel, the runtime and the workers.

mod brand_generated;

/// Product name, command and folders. They come from `brand.toml` only.
pub mod brand {
    pub use crate::brand_generated::*;
}

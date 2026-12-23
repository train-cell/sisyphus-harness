//! The `harness-kernel` binary. All work is in the library; this only passes the exit code on.

fn main() {
    std::process::exit(harness_kernel::cli::run());
}

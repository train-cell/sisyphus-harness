//! The kernel process (decision 0002): one instance per app home, the socket, the handshake, the method
//! table and the calls of the durable crates. `main.rs` only starts [`cli::run`].

pub mod ability;
pub mod answer;
pub mod app;
pub mod attach;
pub mod base;
mod built_in;
pub mod catalog;
pub mod change_answers;
pub mod cli;
mod clock;
mod containers;
pub mod counting;
pub mod envelope;
pub mod errors;
pub mod exam;
pub mod fault;
pub mod gate;
pub mod goods;
pub mod growth;
pub mod guards;
pub mod home;
pub mod intents;
pub mod jobs;
pub mod kit;
pub mod left;
pub mod line;
pub mod lock;
pub mod logs;
pub mod maintenance;
pub mod methods;
pub mod named_files;
pub mod own_program;
pub mod peer;
pub mod places;
pub mod project_folder;
pub mod proposed;
pub mod proposed_jobs;
pub mod provider;
pub mod reply;
pub mod rollout;
pub mod room;
pub mod rules;
pub mod secret_place;
pub mod server;
pub mod servers;
pub mod session;
pub mod store_ports;
pub mod table;
pub mod tokens;
pub mod troubles;
pub mod trust;
pub mod word;
pub mod workers;

/// The protocol this build speaks: major 1, minor 0 (decision 0002, Appendix H1).
pub use harness_protocol::version::PROTOCOL_VERSION;

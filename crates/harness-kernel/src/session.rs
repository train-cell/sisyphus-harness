//! One connection's protocol state: the handshake, then the calls (decision 0002, "Socket protocol").
//! A session answers one line at a time and never touches the socket itself.

use crate::app::App;
use crate::envelope::{failure, id_of, success};
use crate::errors::KernelError;
use harness_protocol::contracts_generated::rpc_generated::Handshake;
use harness_protocol::decode::decode;
use harness_protocol::version::{ProtocolVersion, negotiate};
use harness_protocol::{parse_strict, validate};
use serde_json::{Value, json};
use std::sync::Arc;

/// The largest line in either direction (decision 0002): 4 MiB.
pub const MAX_LINE: usize = 4 << 20;

/// Who is calling, as the token of the handshake says. A caller without a token is `Anonymous`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Principal {
    Anonymous,
    Owner,
    System,
}

/// The answer to one line, and whether the connection ends after it is written.
#[derive(Debug)]
pub struct Reply {
    pub message: Value,
    pub close: bool,
}

/// The protocol state of one connection.
pub struct Session {
    app: Arc<App>,
    principal: Option<Principal>,
}

impl Session {
    pub fn new(app: Arc<App>) -> Self {
        Self {
            app,
            principal: None,
        }
    }

    /// True after a successful handshake.
    pub fn is_ready(&self) -> bool {
        self.principal.is_some()
    }

    /// Answers one line. Every line gets exactly one answer, or the connection ends.
    pub fn handle(&mut self, bytes: &[u8]) -> Reply {
        let Ok(text) = std::str::from_utf8(bytes) else {
            let error = KernelError::new(-32700, "ERR_JSON_SYNTAX", "the line is not UTF-8");
            return Reply {
                message: failure(None, &error),
                close: false,
            };
        };
        let value = match parse_strict(text, MAX_LINE) {
            Ok(value) => value,
            Err(error) => {
                return Reply {
                    message: failure(None, &KernelError::parse(&error)),
                    close: false,
                };
            }
        };
        if let Err(error) = validate("RpcRequest", &value) {
            return Reply {
                message: failure(id_of(&value), &KernelError::envelope(&error)),
                close: false,
            };
        }
        let id = value
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let method = value
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let params = value.get("params").cloned().unwrap_or_else(|| json!({}));
        match self.principal {
            None if method == "kernel.handshake" => self.handshake(&id, &params),
            None => Reply {
                message: failure(
                    Some(&id),
                    &KernelError::unauthenticated("the first message must be kernel.handshake"),
                ),
                close: true,
            },
            Some(principal) => self.call(&id, &method, &params, principal),
        }
    }

    fn handshake(&mut self, id: &str, params: &Value) -> Reply {
        let request: Handshake = match decode(params) {
            Ok(request) => request,
            Err(error) => {
                return Reply {
                    message: failure(Some(id), &KernelError::params(&error)),
                    close: true,
                };
            }
        };
        let (Ok(major), Ok(minor)) = (
            u32::try_from(request.protocol.major),
            u32::try_from(request.protocol.minor),
        ) else {
            return Reply {
                message: failure(
                    Some(id),
                    &KernelError::new(
                        -32602,
                        "ERR_SCHEMA_RANGE",
                        "the protocol version is out of range",
                    ),
                ),
                close: true,
            };
        };
        let client = ProtocolVersion { major, minor };
        let server = harness_protocol::version::PROTOCOL_VERSION;
        if let Err(error) = negotiate(client, server) {
            return Reply {
                message: failure(Some(id), &KernelError::envelope(&error)),
                close: true,
            };
        }
        let principal = match request.session_token.as_deref() {
            None => Principal::Anonymous,
            Some(token) => match self.app.tokens.resolve(token) {
                Some(principal) => principal,
                None => {
                    return Reply {
                        message: failure(
                            Some(id),
                            &KernelError::unauthenticated("the token is not known to this kernel"),
                        ),
                        close: true,
                    };
                }
            },
        };
        self.principal = Some(principal);
        Reply {
            message: success(id, self.handshake_reply()),
            close: false,
        }
    }

    fn handshake_reply(&self) -> Value {
        json!({
            "protocol": {
                "major": harness_protocol::version::PROTOCOL_VERSION.major,
                "minor": harness_protocol::version::PROTOCOL_VERSION.minor,
            },
            "server_version": env!("CARGO_PKG_VERSION"),
            "capabilities": ["kernel"],
            "instance_id": self.app.instance_id,
        })
    }

    fn call(&mut self, id: &str, method: &str, _params: &Value, _principal: Principal) -> Reply {
        let result = match method {
            "kernel.ping" => Ok(json!({"pong": true})),
            "kernel.version" => Ok(json!({
                "server_version": env!("CARGO_PKG_VERSION"),
                "protocol": {
                    "major": harness_protocol::version::PROTOCOL_VERSION.major,
                    "minor": harness_protocol::version::PROTOCOL_VERSION.minor,
                },
            })),
            _ => Err(KernelError::unknown_method()),
        };
        let message = match result {
            Ok(value) => success(id, value),
            Err(error) => failure(Some(id), &error),
        };
        Reply {
            message,
            close: false,
        }
    }
}

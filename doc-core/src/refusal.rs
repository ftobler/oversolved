//! A refused document operation, in the vocabulary of `session/result.ts`.
//!
//! Refusals are values, never panics: the drive, MCP and the editor all show the
//! same message. Messages name what the user chose, never a raw id.

use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RefusalCode {
    NoDocument,
    UnknownMutation,
    Refused,
    RollbackUnsynced,
    PreviewAlreadyOpen,
    PreviewOverSession,
    EditAlreadyOpen,
    UnknownTransaction,
    StaleDerived,
}

impl RefusalCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NoDocument => "no-document",
            Self::UnknownMutation => "unknown-mutation",
            Self::Refused => "refused",
            Self::RollbackUnsynced => "rollback-unsynced",
            Self::PreviewAlreadyOpen => "preview-already-open",
            Self::PreviewOverSession => "preview-over-session",
            Self::EditAlreadyOpen => "edit-already-open",
            Self::UnknownTransaction => "unknown-transaction",
            Self::StaleDerived => "stale-derived",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Refusal {
    pub code: RefusalCode,
    pub message: String,
}

impl Refusal {
    pub fn new(code: RefusalCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    /// The ordinary "the document cannot hold that" refusal.
    pub fn refused(message: impl Into<String>) -> Self {
        Self::new(RefusalCode::Refused, message)
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for Refusal {}

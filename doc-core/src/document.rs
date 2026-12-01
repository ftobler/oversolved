//! The two traits a document kind implements, and the values they exchange.
//!
//! A reducer is pure over `(doc, mutation payload, context)` plus the id source.
//! It returns the ids it created or touched so the host can say what happened
//! without diffing the document; a refusal never leaves a partial edit behind,
//! because the session applies to a clone and swaps only on success.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::ids::IdSource;
use crate::refusal::Refusal;

/// One validator finding. `code` is the stable machine spelling; `message` is
/// the text the UI, the drive and MCP show, and it never names a raw id.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Diagnostic {
    pub code: String,
    pub message: String,
}

impl Diagnostic {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

/// One step of a document format ladder. The runner applies every rung from the
/// file's format number up to `Document::FORMAT`, in order and once each.
pub struct Rung {
    pub from: u32,
    pub to: u32,
    pub apply: fn(&mut serde_json::Value) -> Result<(), Refusal>,
}

/// The no-op classification a mutation reports, named so the two states are not
/// a bare boolean at a call site. `Mutation::idempotent` returns the boolean
/// form; the session uses this wrapper on the guard.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Idempotence {
    Idempotent,
    Effectful,
}

impl Idempotence {
    pub fn of(idempotent: bool) -> Self {
        if idempotent {
            Self::Idempotent
        } else {
            Self::Effectful
        }
    }

    pub fn is_idempotent(self) -> bool {
        self == Self::Idempotent
    }
}

/// What an applied mutation changed. `created` is the id list a command reply
/// names; `touched` is the derive's dirty set.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Applied {
    pub created: Vec<String>,
    pub touched: Vec<String>,
}

impl Applied {
    pub fn empty() -> Self {
        Self::default()
    }

    pub fn created(ids: impl IntoIterator<Item = String>) -> Self {
        Self {
            created: ids.into_iter().collect(),
            touched: Vec::new(),
        }
    }
}

/// A Rust-owned document kind.
///
/// `FORMAT` is the `oversolved` number this build writes. `rungs` upgrades older
/// files to it; see `load`.
pub trait Document: Clone + PartialEq + Serialize + DeserializeOwned + Sized {
    const KIND: &'static str;
    const FORMAT: u32;

    /// Read-only facts reducers may consult (a sheet table, a solve fact). The
    /// session holds the current value and replaces it with `set_context`.
    type Context: Clone;

    fn rungs() -> &'static [Rung];

    fn validate(&self, ctx: &Self::Context) -> Vec<Diagnostic>;
}

/// One replayable document change. `idempotent` is an exhaustive classification
/// per kind: true means an apply that left the document equal is a dead step and
/// records nothing, false means the entry lands even when the content did not
/// move (the classification is a decision, not a diff).
pub trait Mutation<D: Document>: Serialize + DeserializeOwned {
    fn label(&self) -> String;

    fn idempotent(&self) -> bool;

    fn apply(&self, doc: &mut D, ctx: &D::Context, ids: &mut IdSource) -> Result<Applied, Refusal>;
}

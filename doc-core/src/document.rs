//! The two traits a document kind implements, and the values they exchange.
//!
//! A reducer is pure over `(doc, mutation payload, context)` plus the id source.
//! It returns the ids it created or touched so the host can say what happened
//! without diffing the document; a refusal never leaves a partial edit behind,
//! because the session applies to a clone and swaps only on success.

use std::collections::BTreeSet;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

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

/// One feature-log entry a lenient load skipped because the typed reader or
/// the per-kind validator refused it. `name` follows the validator's naming
/// rule: a label, else the kind and its ordinal, else `feature N`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SkippedFeature {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    pub reason: String,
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
/// names; `touched` is the derive's dirty set; `scaled` is a reducer's view
/// hint for a document-wide scale (the factor a caller's camera follows).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Applied {
    pub created: Vec<String>,
    pub touched: Vec<String>,
    pub scaled: Option<f64>,
}

impl Applied {
    pub fn empty() -> Self {
        Self::default()
    }

    pub fn created(ids: impl IntoIterator<Item = String>) -> Self {
        Self {
            created: ids.into_iter().collect(),
            touched: Vec::new(),
            scaled: None,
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

    /// Why the typed reader refused the upgraded JSON. The default is the
    /// reader's own sentence; a kind overrides it to name the feature.
    fn describe_read_error(_value: &Value, error: serde_json::Error) -> String {
        error.to_string()
    }

    /// Drop feature-log entries the typed reader cannot accept for a lenient
    /// open, naming each one dropped. The default skips nothing.
    fn skip_unreadable_features(_value: &mut Value) -> Vec<SkippedFeature> {
        Vec::new()
    }

    /// Whether two documents differ for a transaction's push decision. The
    /// default is exact equality. A kind whose solver writes fields back into
    /// the document overrides this to compare only the authored content, so a
    /// write-back cannot manufacture an edit out of nothing.
    fn differs_for_session(&self, other: &Self) -> bool {
        self != other
    }
}

/// The accumulated state of one open placement gesture. Kept generic so
/// `doc-core` stays blind: a mutation kind decides which ids belong to its
/// gesture.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlacementGesture<M> {
    /// The dimension insert whose label names the gesture's entry.
    pub mutation: Option<M>,
    /// The ids the gesture's insert minted, including a substituted one.
    pub constraint_ids: BTreeSet<String>,
    /// The projection targets the gesture materialized (`entity:<f>:<e>`).
    pub projection_targets: BTreeSet<String>,
}

impl<M> Default for PlacementGesture<M> {
    fn default() -> Self {
        Self {
            mutation: None,
            constraint_ids: BTreeSet::new(),
            projection_targets: BTreeSet::new(),
        }
    }
}

/// One replayable document change. `idempotent` is an exhaustive classification
/// per kind: true means an apply that left the document equal is a dead step and
/// records nothing, false means the entry lands even when the content did not
/// move (the classification is a decision, not a diff).
pub trait Mutation<D: Document>: Serialize + DeserializeOwned {
    fn label(&self) -> String;

    fn idempotent(&self) -> bool;

    fn apply(&self, doc: &mut D, ctx: &D::Context, ids: &mut IdSource) -> Result<Applied, Refusal>;

    /// The three-valued dead-step rule. The default is the two-valued one every
    /// early kind used: an idempotent apply that left the document equal is a
    /// dead step, and a group is dead only when every member is idempotent and
    /// the whole document is equal. A kind whose creators and deletes can
    /// legally leave the document equal overrides this without changing the
    /// classification table.
    fn dead_step(&self, before: &D, after: &D, group: bool, all_idempotent: bool) -> bool {
        if group {
            all_idempotent && before == after
        } else {
            self.idempotent() && before == after
        }
    }

    /// A policy pass over one applied mutation, run on the clone immediately
    /// after its reducer. The part kind moves an added row into the slot its
    /// payload names here, so a later mutation in the same group sees the final
    /// order. Default: nothing.
    fn after_apply(&self, _before: &D, _after: &mut D) -> Option<String>
    where
        Self: Sized,
    {
        None
    }

    /// A policy pass over the whole applied set, run on the clone before the
    /// dead-step test. A kind uses it for document writes that belong to the
    /// edit rather than to one reducer, such as the rollback mirror. It never
    /// runs after the compare, so a refused or dead step leaves the document
    /// exactly as it was.
    fn finish_set(
        _before: &D,
        _after: &mut D,
        _inserted: &[String],
        _mutations: &[Self],
        _ctx: &D::Context,
    ) where
        Self: Sized,
    {
    }

    /// Which mutations the open placement gesture withholds. A group is in the
    /// gesture only when every member belongs to it. Default: nothing joins.
    fn placement_swallows(_gesture: &PlacementGesture<Self>, _mutations: &[Self]) -> bool
    where
        Self: Sized,
    {
        false
    }

    /// Remember what an applied gesture set contributed, after it landed.
    fn placement_record(
        _gesture: &mut PlacementGesture<Self>,
        _mutations: &[Self],
        _created: &[String],
    ) where
        Self: Sized,
    {
    }

    /// Give an open placement gesture its own opening snapshot for the writes
    /// that edit a value live. Called on the clone ahead of the reducer for
    /// every placement-scope mutation, with `live` as the document just before
    /// that mutation: `opening` is the gesture's slot, None until this kind's
    /// first value write captures `live` there, Some on the later ones. A kind
    /// restores from `opening` into `doc` without touching writes outside the
    /// value edit. Default: nothing.
    fn placement_rewind(
        _opening: &mut Option<D>,
        _live: &D,
        _doc: &mut D,
        _gesture: &PlacementGesture<Self>,
        _mutations: &[Self],
    ) where
        Self: Sized,
    {
    }

    /// The label a placement commit lands when no dimension insert was
    /// recorded. A projection-only gesture names the projection.
    fn placement_label(_gesture: &PlacementGesture<Self>) -> String
    where
        Self: Sized,
    {
        "commit placement".to_string()
    }

    /// Whether this mutation is in the preview's scoped set (a colour change).
    /// A live preview swallows these and lets anything else escape.
    fn preview_scope(&self) -> bool {
        false
    }

    /// Whether this mutation writes a part-style field. The session diff strips
    /// `part_style`, so a suppressed edit remembers these to earn its aggregate.
    /// The set is wider than the preview's: a rename or a visibility flag is a
    /// real style write the preview never produces.
    fn writes_style(&self) -> bool {
        false
    }

    /// The label a preview commit composes from the fields the preview wrote,
    /// or None when nothing of that kind changed. Default: no composed label.
    fn preview_label(_before: &D, _after: &D) -> Option<String>
    where
        Self: Sized,
    {
        None
    }

    /// The mutation a preview entry stores as its meta when the composed label
    /// came from the document diff. Default: use the caller's mutation.
    fn preview_meta(_label: &str, _composed: bool) -> Option<Self>
    where
        Self: Sized,
    {
        None
    }

    /// The label and meta a resolved preview lands when its diff has nothing to
    /// compose a label from and the caller handed none (an edit session opening
    /// over a preview, a redo resolving one).
    fn preview_fallback() -> Option<(String, Self)>
    where
        Self: Sized,
    {
        None
    }

    /// The label an edit session's aggregate entry lands when the caller passed
    /// none. The part kind reads the edited feature from its context.
    fn edit_label(_ctx: &D::Context) -> Option<String>
    where
        Self: Sized,
    {
        None
    }

    /// The mutation an edit session's aggregate entry stores as its meta.
    fn edit_meta(_ctx: &D::Context) -> Option<Self>
    where
        Self: Sized,
    {
        None
    }
}

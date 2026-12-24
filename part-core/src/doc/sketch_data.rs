//! The authored contents of a sketch feature. Entity parameters stay a flat
//! number list, exactly as the registry and the solver read them.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::kinds::Handles;
use crate::shared::{ConstraintOperand, NumberOrExpr, TrueLiteral};

/// The sketch axis a linear-style diameter measures along: `x` spans the
/// circle's left and right extremes, `y` its bottom and top.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum LinearAxis {
    X,
    Y,
}

/// One sketch entity's identity and the flags every kind shares. The geometry
/// itself lives in the feature's `initial` table.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct PartEntityDef {
    pub id: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub construction: Option<bool>,
    /// `fit_spline` only: which end handles the initial params carry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub handles: Option<Handles>,
}

/// A face projection's last good member geometry, keyed by the same
/// construction token as `members`. Written only by the solve write-back, so a
/// miss has a boundary to leave in the sketch as free geometry.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ProjectionCast {
    pub kind: String,
    pub params: Vec<f64>,
}

/// One authored constraint. The operand fields are query strings, so they keep
/// the `$` spelling a sketch uses internally.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct PartConstraint {
    pub id: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub value: Option<NumberOrExpr>,
    /// An optional expression name for a dimension; its value publishes to the
    /// expression scope of every feature after the owning sketch and, while the
    /// dimension drives, to the other dimensions of that sketch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub target: Option<ConstraintOperand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub a: Option<ConstraintOperand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub b: Option<ConstraintOperand>,
    /// N-ary refs used by sugar constructions such as `ngon`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub refs: Option<Vec<ConstraintOperand>>,
    /// The n-gon's construction circumcircle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub circle: Option<ConstraintOperand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub line: Option<ConstraintOperand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub arc: Option<ConstraintOperand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub point: Option<ConstraintOperand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub point_a: Option<ConstraintOperand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub point_b: Option<ConstraintOperand>,
    /// The id of another constraint in the same sketch, not an entity ref.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub axis: Option<ConstraintOperand>,
    /// A diameter drawn as a linear dimension across the circle along this
    /// sketch axis, chosen at placement; absent draws it radially.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub linear_axis: Option<LinearAxis>,
    /// +1 or -1: which side a signed directional dimension measures.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub sign: Option<f64>,
    /// Label position, a 2D offset in sketch space.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub pos: Option<[f64; 2]>,
    /// A projection constraint's source pick.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub source: Option<String>,
    /// A face projection's derived membership: construction token to member id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub members: Option<BTreeMap<String, String>>,
    /// Construction tokens the user removed from a projected face wire.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub excluded: Option<Vec<String>>,
    /// A face projection whose whole wire is construction geometry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub construction: Option<bool>,
    /// A reference dimension: it measures solved geometry without driving it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub driven: Option<TrueLiteral>,
    /// An angular dimension whose label sits in a supplement wedge: `value` is
    /// the number (or expression) the label shows and the solve reads
    /// `180 - value` as theta. Authored by placement and label drags only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub supplement: Option<TrueLiteral>,
    /// A redundant but deliberate geometric driver that rules out another
    /// branch of the same constraint set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub hold: Option<TrueLiteral>,
    /// A face projection's last good member geometry, keyed like `members`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub cast: Option<BTreeMap<String, ProjectionCast>>,
    /// The last solve could not resolve this projection's source, so its held
    /// geometry is free until it does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub dormant: Option<TrueLiteral>,
}

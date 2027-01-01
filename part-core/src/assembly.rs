//! The assembly document: instances, mates and the assembly feature log.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::doc::plane::PlaneDef;
use crate::doc::view::ViewBlock;
use crate::doc::PartStyleEntry;
use crate::kinds::{AssemblyFeatureKind, AssemblyKind, MateKind};
use crate::shared::NumberOrExpr;

/// A part instance's rigid placement in the assembly frame.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct Transform3D {
    pub tx: f64,
    pub ty: f64,
    pub tz: f64,
    pub qx: f64,
    pub qy: f64,
    pub qz: f64,
    pub qw: f64,
}

/// The geometric identity of a mate's element, captured when it is first
/// authored.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct MateAnchorDescriptor {
    /// The element's construction token, the strongest cross-edit key.
    pub geom_hash: String,
    pub kind: String,
    /// The body's creating feature, the tier-2 scope.
    pub created_by: String,
    /// The anchor point in the part's local frame at capture.
    pub point: [f64; 3],
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct MateRef {
    pub part: String,
    pub anchor: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub anchor_descriptor: Option<MateAnchorDescriptor>,
    /// The anchor on the same part whose axis this reference borrows: the
    /// entity that was hovered when a point on its boundary was picked, so a
    /// corner picked from a face takes that face's normal. Absent when the
    /// reference uses its own anchor's axis. Resolved by the same identity
    /// chain as `anchor`, never a frozen vector.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub axis_anchor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    /// Boxed: rare, and inline it doubles every mutation carrying a ref.
    pub axis_descriptor: Option<Box<MateAnchorDescriptor>>,
}

/// A mate offset authored as a vector in body A's local frame. Components are
/// individually optional; a missing component is 0. Mate expressions are
/// refused by the solve today; send numbers.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct MateOffsetVec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub x: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub y: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub z: Option<NumberOrExpr>,
}

/// A mate offset in either authoring form. A bare number is a signed distance
/// along body A's anchor axis, which is the vector `offset * axis_a` in that
/// same local frame; a vector is in body A's local frame, and a missing
/// component is 0. B's anchor sits at A's anchor plus the offset (fixed);
/// parallel_plane_distance reads it as the plane separation along A's normal
/// and tangential as a surface clearance. Mate expressions are refused by the
/// solve today; send numbers.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub enum MateOffset {
    Number(f64),
    Expr(String),
    Vec(MateOffsetVec),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct MateFeatureDef {
    pub kind: MateKind,
    /// The user-facing name minted when the mate is appended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub label: Option<String>,
    pub ref_a: MateRef,
    pub ref_b: MateRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub flip: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub ratio: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub offset: Option<MateOffset>,
    /// Degrees. Mate expressions are refused by the solve today; send numbers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub angle: Option<NumberOrExpr>,
    /// Millimetres. Mate expressions are refused by the solve today; send
    /// numbers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub radius: Option<NumberOrExpr>,
    /// One-sided joint bound: degrees on a rotating hinge (about the same zero
    /// as `angle`, inside (-180, 180]), millimetres of axial separation on a
    /// sliding joint. Absent means an open end. Mate expressions are refused by
    /// the solve today; send numbers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub limit_min: Option<NumberOrExpr>,
    /// The other end of the joint range; absent means open. Both bounds are
    /// inclusive and contribute no constraint while the joint is inside them.
    /// Mate expressions are refused by the solve today; send numbers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub limit_max: Option<NumberOrExpr>,
}

/// A mate feature: its id travels with the payload because the solver keys its
/// per-mate marks by it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct MateFeature {
    pub id: String,
    pub mate: MateFeatureDef,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct PartInstance {
    pub handle: String,
    pub doc_id: String,
    /// One body inside the bound part document. Absent is the legacy
    /// whole-document binding, never written by a new placement.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub part_id: Option<String>,
    /// The part's rev at placement, kept as provenance only.
    pub doc_rev: u32,
    pub transform: Transform3D,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub fixed: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct AssemblyFeature {
    pub id: String,
    pub kind: AssemblyFeatureKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub instance: Option<PartInstance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub mate: Option<MateFeatureDef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub definition: Option<PlaneDef>,
    /// Built-in planes only: hidden unless explicitly shown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct AssemblyDoc {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub oversolved: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<u32>,
    pub kind: AssemblyKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub features: Option<Vec<AssemblyFeature>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub part_style: Option<BTreeMap<String, PartStyleEntry>>,
    /// The viewport's viewer options, the assembly's own canvas and the same
    /// document rule as the part: only keys that differ from the defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub view: Option<ViewBlock>,
}

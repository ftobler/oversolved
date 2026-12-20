//! The sheet metal feature payloads: the Convert seed, edge flanges, bends and
//! End.

use serde::{Deserialize, Serialize};

use crate::kinds::{
    SheetBendFixedSide, SheetBendLinePosition, SheetDirection, SheetFlangePosition, SheetLengthRef,
    SheetMetalEndFlat, SheetRipRelief,
};
use crate::shared::{NumberOrExpr, Ref};

/// The rip targets a Convert stores.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SheetMetalRipDef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub targets: Option<Vec<Ref>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub gap: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub relief: Option<SheetRipRelief>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SheetMetalStartFeatureDef {
    /// A face query; it names the body too.
    pub fixed_face: Ref,
    /// Absent means deduce from the solid at recognition.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub thickness: Option<NumberOrExpr>,
    /// Defaults to 0.44 when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub k_factor: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub default_radius: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub rips: Option<SheetMetalRipDef>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SheetEdgeFlangeFeatureDef {
    /// Straight outline edges of panels, A or B skin.
    pub edges: Vec<Ref>,
    pub length: NumberOrExpr,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub length_ref: Option<SheetLengthRef>,
    /// Deflection angle in degrees, never the included angle; absent means 90.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub angle: Option<NumberOrExpr>,
    /// Relative to the A skin: up makes A the bend's inner surface.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub direction: Option<SheetDirection>,
    /// Defaults to the seed's default radius, else the recognized model's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub radius: Option<NumberOrExpr>,
    /// Per-bend K override, stored under the minted bend id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub k: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub position: Option<SheetFlangePosition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SheetBendFeatureDef {
    /// One straight sketch line lying in a panel's A or B skin plane.
    pub line: Ref,
    /// Deflection angle in degrees, never the included angle; absent means 90.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub angle: Option<NumberOrExpr>,
    /// Relative to the A skin: up makes A the bend's inner surface.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub direction: Option<SheetDirection>,
    /// Defaults to the seed's default radius, else the recognized model's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub radius: Option<NumberOrExpr>,
    /// Which side of the line stays put; left is seen from the A skin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub fixed_side: Option<SheetBendFixedSide>,
    /// Where the bend zone sits relative to the line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub line_position: Option<SheetBendLinePosition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SheetMetalEndFeatureDef {
    /// The start feature whose tracked body this ends.
    pub start: Ref,
    pub flat: SheetMetalEndFlat,
}

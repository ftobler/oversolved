//! The swept, blended and boolean feature payloads.
//!
//! Fields keep the TypeScript names exactly; an optional TypeScript field is an
//! `Option` that serialises by omission, never a written null.

use serde::{Deserialize, Serialize};

use crate::kinds::{
    BooleanOperation, ChamferKind, ExtrudeDirection, ExtrudeOperation, ExtrudeTermination,
    RevolveDirection, ShellDirection, ShellJoin, SweepTransition, UpToStart,
};
use crate::shared::{NumberOrExpr, Ref, RefOrList, Required};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ExtrudeFeatureDef {
    pub sketch: RefOrList,
    /// Required for a blind sweep and the up-to fallback; a through-all cut
    /// stores no distance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub distance: Option<NumberOrExpr>,
    /// A pre-rename document's spelling of `distance`; the loader settles it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub depth: Option<NumberOrExpr>,
    /// Degrees of draft along the sweep.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub taper: Option<NumberOrExpr>,
    /// Degrees of rotation of the profile about the sweep axis.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub twist: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub direction: Option<ExtrudeDirection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub termination: Option<ExtrudeTermination>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub up_to: Option<Ref>,
    /// Material-signed stop offset for up_to and up_to_next.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub up_to_offset: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub up_to_start: Option<UpToStart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub operation: Option<ExtrudeOperation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub merge_target: Option<Ref>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct RevolveFeatureDef {
    pub sketch: RefOrList,
    pub angle: NumberOrExpr,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub direction: Option<RevolveDirection>,
    /// Required at solve time; there is no stored or default axis.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub axis: Option<Ref>,
    /// A legacy stored axis vector. Not part of the authored surface; kept on
    /// the wire so an older document loads unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(skip))]
    #[cfg_attr(test, schemars(skip))]
    pub axis_direction: Option<[f64; 3]>,
    /// A legacy axis origin on the same row. Not part of the authored surface.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(skip))]
    #[cfg_attr(test, schemars(skip))]
    pub axis_origin: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub operation: Option<ExtrudeOperation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub merge_target: Option<Ref>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SweepFeatureDef {
    #[serde(skip_serializing_if = "Required::is_none")]
    pub sketch: Required<RefOrList>,
    /// The spine references: sketch edges that form the path.
    pub path: RefOrList,
    /// How the profile turns a sharp path corner; absent means mitre.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub transition: Option<SweepTransition>,
    /// Every resolved outer loop is one section the path pierces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub multisection: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub operation: Option<ExtrudeOperation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub merge_target: Option<Ref>,
    /// The pre-rename spelling of `sketch` an older sweep document stores. Not
    /// part of the authored surface; the loader settles it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(skip))]
    #[cfg_attr(test, schemars(skip))]
    pub profile: Option<RefOrList>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct WrapFeatureDef {
    /// The profile reference or references, all on one sketch plane.
    pub sketch: RefOrList,
    /// The face to wrap onto; required at solve time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub target: Option<Ref>,
    pub height: NumberOrExpr,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub operation: Option<ExtrudeOperation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub merge_target: Option<Ref>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct FilletFeatureDef {
    pub edges: Vec<Ref>,
    pub radius: NumberOrExpr,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ChamferFeatureDef {
    pub edges: Vec<Ref>,
    pub distance: NumberOrExpr,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub kind: Option<ChamferKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub angle: Option<NumberOrExpr>,
    /// Two-distance only: the leg on the face opposite the reference face.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub distance2: Option<NumberOrExpr>,
    /// Angle-distance and two-distance: measure on the edge's other face.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub reverse: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ShellFeatureDef {
    /// The removed faces; empty for a closed hollow, which names `source_body`.
    pub faces: Vec<Ref>,
    pub thickness: NumberOrExpr,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub direction: Option<ShellDirection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub join: Option<ShellJoin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub source_body: Option<Ref>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct MoveFaceFeatureDef {
    /// Faces to move, each along its own outward normal.
    pub faces: Vec<Ref>,
    /// Signed along each face's outward normal; positive adds material.
    pub distance: NumberOrExpr,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DeleteFaceFeatureDef {
    pub faces: Vec<Ref>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct BooleanFeatureDef {
    pub operation: BooleanOperation,
    pub target: Ref,
    #[serde(skip_serializing_if = "Required::is_none")]
    pub tools: Required<Vec<Ref>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub keep_tools: Option<bool>,
    /// Signed millimetres, subtract only: the tool grows or shrinks before the
    /// cut.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub clearance: Option<NumberOrExpr>,
    /// The pre-rename single-tool spelling. Not part of the authored surface;
    /// the loader settles it into `tools`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(skip))]
    #[cfg_attr(test, schemars(skip))]
    pub tool: Option<Ref>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct DeletePartFeatureDef {
    /// One reference per body to remove.
    pub bodies: Vec<Ref>,
}

// `sketch` and `tools` are required on the authored surface but a legacy row
// may omit them in favour of `profile` or `tool`. A shadow wire type keeps the
// omission legal on the way in without making the generated type optional.

impl<'de> Deserialize<'de> for SweepFeatureDef {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Wire {
            #[serde(default)]
            sketch: Option<RefOrList>,
            path: RefOrList,
            #[serde(default)]
            transition: Option<SweepTransition>,
            #[serde(default)]
            multisection: Option<bool>,
            #[serde(default)]
            operation: Option<ExtrudeOperation>,
            #[serde(default)]
            merge_target: Option<Ref>,
            #[serde(default)]
            profile: Option<RefOrList>,
        }
        let wire = Wire::deserialize(deserializer)?;
        Ok(Self {
            sketch: wire.sketch.into(),
            path: wire.path,
            transition: wire.transition,
            multisection: wire.multisection,
            operation: wire.operation,
            merge_target: wire.merge_target,
            profile: wire.profile,
        })
    }
}

impl<'de> Deserialize<'de> for BooleanFeatureDef {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Wire {
            operation: BooleanOperation,
            target: Ref,
            #[serde(default)]
            tools: Option<Vec<Ref>>,
            #[serde(default)]
            keep_tools: Option<bool>,
            #[serde(default)]
            clearance: Option<NumberOrExpr>,
            #[serde(default)]
            tool: Option<Ref>,
        }
        let wire = Wire::deserialize(deserializer)?;
        Ok(Self {
            operation: wire.operation,
            target: wire.target,
            tools: wire.tools.into(),
            keep_tools: wire.keep_tools,
            clearance: wire.clearance,
            tool: wire.tool,
        })
    }
}

//! The part document and the tables it owns.

pub mod features;
pub mod plane;
pub mod sketch_data;
pub mod view;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::kinds::LengthUnit;
use features::PartFeature;
use view::ViewBlock;

pub use features::{FeatureBase, PartFeature as Feature};
pub use plane::PlaneDef;
pub use sketch_data::{PartConstraint, PartEntityDef};

/// A solved sketch frame: a row-major 3x3 rotation and a world-space origin.
/// The app draws a sketch whose plane no longer resolves on its stored
/// `edit_frame`; the kernel never reads it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct PlaneTransform {
    /// Row-major 3x3 rotation matrix.
    pub rotation: [f64; 9],
    /// The world-space origin [x, y, z].
    pub origin: [f64; 3],
}

/// One body's appearance. Every field is optional because the entry is built up
/// by separate style commands.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct PartStyleEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
    /// 0 to 1, 0 opaque and 1 fully transparent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub transparency: Option<f64>,
    /// 0 to 1, 0 non-metallic and 1 fully metallic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub metalness: Option<f64>,
    /// 0 to 1, 0 smooth and 1 rough.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub roughness: Option<f64>,
    /// 0 to 1, 0 opaque and 1 fully transmissive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub transmission: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub created_by: Option<String>,
}

/// The part document. The loader's migration ladder settles the format number;
/// this type only mirrors the stored surface.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct PartDoc {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub oversolved: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub kind: Option<String>,
    /// The feature-tree rollback bar position; absent means end of stack.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub rollback: Option<u32>,
    /// Millimetres is the default and is written as the absence of the key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub length_unit: Option<LengthUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub features: Option<Vec<PartFeature>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub part_style: Option<BTreeMap<String, PartStyleEntry>>,
    /// The viewport's viewer options, written only where they differ from the
    /// defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub view: Option<ViewBlock>,
}

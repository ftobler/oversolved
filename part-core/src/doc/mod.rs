//! The part document and the tables it owns.

pub mod features;
pub mod plane;
pub mod sketch_data;
pub mod view;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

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

/// The three part axes an FDM build direction can name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Axis3 {
    X,
    Y,
    Z,
}

/// A per-body procedural surface finish. Absent means smooth.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PartFinish {
    /// Painted or rough cast surface.
    Textured,
    /// 3D-print layer lines perpendicular to `up`.
    Fdm { up: Axis3 },
}

/// One malformed finish value: the subfield below the finish field (`kind`,
/// `up` or an unknown key) and the sentence to report there. The loader and the
/// mutation reducer both format from this one walk, so a new finish kind is
/// defined in `PartFinish` once.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FinishRefusal {
    pub field: String,
    pub message: String,
}

impl FinishRefusal {
    fn new(field: &str, message: impl Into<String>) -> Self {
        Self {
            field: field.to_string(),
            message: message.into(),
        }
    }
}

fn finish_json(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "a non-JSON value".to_string())
}

impl PartFinish {
    /// Read a stored or mutation finish value strictly. The caller owns the
    /// null (smooth) contract; this only accepts a tagged object.
    pub fn from_value(value: &Value) -> Result<Self, String> {
        let Some(map) = value.as_object() else {
            return Err("finish must be an object or null".to_string());
        };
        Self::from_map(map)
            .map_err(|refusal| format!("finish.{} {}", refusal.field, refusal.message))
    }

    /// Validate and parse one tagged finish map. Shared by the mutation reducer
    /// (`from_value`) and the load gate (`check_finish`).
    pub fn from_map(map: &Map<String, Value>) -> Result<Self, FinishRefusal> {
        let kind = match map.get("kind") {
            None => return Err(FinishRefusal::new("kind", "is required")),
            Some(kind) => match kind.as_str() {
                Some(kind) => kind,
                None => {
                    return Err(FinishRefusal::new(
                        "kind",
                        format!("must be \"textured\" or \"fdm\", got {}", finish_json(kind)),
                    ))
                }
            },
        };
        match kind {
            "textured" => {
                if let Some(extra) = map.keys().find(|key| key.as_str() != "kind") {
                    return Err(FinishRefusal::new(
                        extra,
                        "is not a field of a textured finish",
                    ));
                }
                Ok(Self::Textured)
            }
            "fdm" => {
                let up = match map.get("up") {
                    None => return Err(FinishRefusal::new("up", "is required")),
                    Some(up) => match up.as_str() {
                        Some("x") => Axis3::X,
                        Some("y") => Axis3::Y,
                        Some("z") => Axis3::Z,
                        _ => {
                            return Err(FinishRefusal::new(
                                "up",
                                format!("must be \"x\", \"y\" or \"z\", got {}", finish_json(up)),
                            ))
                        }
                    },
                };
                if let Some(extra) = map
                    .keys()
                    .find(|key| !matches!(key.as_str(), "kind" | "up"))
                {
                    return Err(FinishRefusal::new(extra, "is not a field of an FDM finish"));
                }
                Ok(Self::Fdm { up })
            }
            other => Err(FinishRefusal::new(
                "kind",
                format!(
                    "must be \"textured\" or \"fdm\", got {}",
                    finish_json(&Value::String(other.to_string()))
                ),
            )),
        }
    }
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
    /// Absent means smooth.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub finish: Option<PartFinish>,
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_finish_round_trips_as_the_tagged_wire_shape() {
        for (value, parsed) in [
            (json!({ "kind": "textured" }), PartFinish::Textured),
            (
                json!({ "kind": "fdm", "up": "z" }),
                PartFinish::Fdm { up: Axis3::Z },
            ),
            (
                json!({ "kind": "fdm", "up": "x" }),
                PartFinish::Fdm { up: Axis3::X },
            ),
        ] {
            let read: PartFinish =
                serde_json::from_value(value.clone()).expect("the finish parses");
            assert_eq!(read, parsed);
            let written = serde_json::to_value(&read).expect("the finish serialises");
            assert_eq!(written, value);
        }
    }

    #[test]
    fn a_style_entry_keeps_its_finish_and_omits_a_smooth_one() {
        let entry: PartStyleEntry = serde_json::from_value(json!({
            "color": "#ff0000",
            "finish": { "kind": "fdm", "up": "y" }
        }))
        .expect("the style entry parses");
        assert_eq!(entry.finish, Some(PartFinish::Fdm { up: Axis3::Y }));
        let written = serde_json::to_value(&entry).expect("the style entry serialises");
        assert_eq!(written["finish"], json!({ "kind": "fdm", "up": "y" }));

        let smooth: PartStyleEntry = serde_json::from_value(json!({ "color": "#ff0000" }))
            .expect("a smooth style entry parses");
        assert_eq!(smooth.finish, None);
        let written = serde_json::to_value(&smooth).expect("the style entry serialises");
        assert!(written.get("finish").is_none());
    }
}

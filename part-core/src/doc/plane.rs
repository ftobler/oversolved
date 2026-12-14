//! A datum plane definition: the feature's payload and the assembly's plane
//! feature share it.

use serde::{Deserialize, Serialize};

use crate::kinds::{PlaneAxis, PlaneMode};
use crate::shared::{NumberOrExpr, Ref};

/// A point or vertex reference, or world coordinates.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub enum PlaneOrigin {
    Ref(Ref),
    Point([f64; 3]),
}

/// The axis an origin-rotation plane swings about: a world axis letter or a
/// direction vector.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub enum PlaneRotationAxis {
    Axis(PlaneAxis),
    Vector([f64; 3]),
}

/// How a plane feature is built. Every field is optional because the stored
/// document keeps fields the active mode does not read.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct PlaneDef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub mode: Option<PlaneMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plane: Option<Ref>,
    /// The second reference of `mid_plane`: the plane the result sits halfway
    /// to. Every other mode reads only `plane`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plane2: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub offset: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub p1: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub p2: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub p3: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub point: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub line: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub edge: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub face: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub angle: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub rotation: Option<NumberOrExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub origin: Option<PlaneOrigin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub rotation_axis: Option<PlaneRotationAxis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub rotation_angle: Option<NumberOrExpr>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_mid_plane_keeps_its_second_ref_through_a_typed_round_trip() {
        let stored = json!({
            "mode": "mid_plane",
            "plane": "@builtin_plane_front",
            "plane2": "?15,4,9;@cls_yp:flatface",
        });
        let def: PlaneDef = serde_json::from_value(stored).expect("a mid plane definition reads");
        assert_eq!(def.mode, Some(PlaneMode::MidPlane));
        assert_eq!(
            def.plane2.as_ref().map(Ref::as_str),
            Some("?15,4,9;@cls_yp:flatface")
        );

        let back = serde_json::to_value(&def).expect("the definition writes back");
        assert_eq!(back["mode"], json!("mid_plane"));
        assert_eq!(back["plane2"], json!("?15,4,9;@cls_yp:flatface"));
    }

    #[test]
    fn a_mid_plane_survives_the_document_round_trip_gate() {
        let doc = json!({
            "version": 10,
            "kind": "part",
            "features": [{
                "id": "pl1", "kind": "plane",
                "definition": {
                    "mode": "mid_plane",
                    "plane": "@builtin_plane_front",
                    "plane2": "@pl2",
                    "rotation": 30,
                },
            }],
        });
        let text = crate::round_trip_json(&doc.to_string()).expect("the document reads");
        let value: serde_json::Value = serde_json::from_str(&text).expect("the output is JSON");
        let definition = &value["features"][0]["definition"];
        assert_eq!(definition["mode"], json!("mid_plane"));
        assert_eq!(definition["plane"], json!("@builtin_plane_front"));
        assert_eq!(definition["plane2"], json!("@pl2"));
        assert_eq!(definition["rotation"], json!(30));
    }
}

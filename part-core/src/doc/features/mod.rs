//! Part features: the base fields, the 29 payload structs and the union the
//! document stores.

pub mod derive;
pub mod hole;
pub mod mark;
pub mod patterns;
pub mod sheet;
pub mod structs;
pub mod swept;
pub mod transform;

use serde::{Deserialize, Serialize};

pub use derive::DerivePartDef;
pub use hole::HoleFeatureDef;
pub use mark::{KnurlPattern, KnurlSpec, MarkSpec, SurfaceMarkFeatureDef, ThreadSpec};
pub use patterns::{CircularPatternDef, CurvePatternDef, InstancePatternDef, LinearPatternDef};
pub use sheet::{
    SheetBendFeatureDef, SheetEdgeFlangeFeatureDef, SheetMetalEndFeatureDef,
    SheetMetalStartFeatureDef,
};
pub use structs::*;
pub use swept::{
    BooleanFeatureDef, ChamferFeatureDef, DeleteFaceFeatureDef, DeletePartFeatureDef,
    ExtrudeFeatureDef, FilletFeatureDef, MoveFaceFeatureDef, RevolveFeatureDef, ShellFeatureDef,
    SweepFeatureDef, WrapFeatureDef,
};
pub use transform::{
    HelixFeatureDef, MirrorFeatureDef, SplitFeatureDef, TransformFeatureDef, VariableFeatureDef,
};

/// The fields every feature carries. Declared for the generated TypeScript
/// view; each struct repeats them inline.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct FeatureBase {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub label: Option<String>,
    /// Absent means visible.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
    /// Absent or false means active.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub suppressed: Option<bool>,
}

/// A closed feature log entry. The variant is chosen by the struct's own
/// single-variant `kind`; every other variant refuses it by `deny_unknown_fields`.
/// Deserialisation dispatches on `kind` by hand so an unknown field names the
/// feature kind instead of collapsing into serde's untagged "no variant" error.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub enum PartFeature {
    Origin(OriginFeature),
    Sketch(SketchFeature),
    Plane(PlaneFeature),
    Extrude(ExtrudeFeature),
    Revolve(RevolveFeature),
    Sweep(SweepFeature),
    Wrap(WrapFeature),
    Fillet(FilletFeature),
    Chamfer(ChamferFeature),
    Shell(ShellFeature),
    MoveFace(MoveFaceFeature),
    DeleteFace(DeleteFaceFeature),
    Boolean(BooleanFeature),
    LinearPattern(LinearPatternFeature),
    CircularPattern(CircularPatternFeature),
    CurvePattern(CurvePatternFeature),
    InstancePattern(InstancePatternFeature),
    DerivePart(DerivePartFeature),
    DeleteBody(DeletePartFeature),
    Hole(HoleFeature),
    SurfaceMark(SurfaceMarkFeature),
    Transform(TransformFeature),
    Mirror(MirrorFeature),
    Split(SplitFeature),
    Variable(VariableFeature),
    Helix(HelixFeature),
    ImportStep(ImportStepFeature),
    SheetMetalStart(SheetMetalStartFeature),
    SheetEdgeFlange(SheetEdgeFlangeFeature),
    SheetBend(SheetBendFeature),
    SheetMetalEnd(SheetMetalEndFeature),
}

impl<'de> Deserialize<'de> for PartFeature {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error as _;

        macro_rules! dispatch {
            ($value:expr, $kind:expr, $($name:literal => $variant:ident($ty:ty)),* $(,)?) => {
                match $kind {
                    $(
                        $name => serde_json::from_value::<$ty>($value)
                            .map(PartFeature::$variant)
                            .map_err(|error| D::Error::custom(format!("{}: {error}", $name))),
                    )*
                    other => Err(D::Error::custom(format!(
                        "unknown feature kind {other:?}; expected one of {}",
                        [$(stringify!($name)),*].join(", ")
                    ))),
                }
            };
        }

        let value = serde_json::Value::deserialize(deserializer)?;
        let kind = value
            .get("kind")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| D::Error::custom("a feature has no string kind"))?
            .to_string();
        dispatch!(
            value,
            kind.as_str(),
            "origin" => Origin(OriginFeature),
            "sketch" => Sketch(SketchFeature),
            "plane" => Plane(PlaneFeature),
            "extrude" => Extrude(ExtrudeFeature),
            "revolve" => Revolve(RevolveFeature),
            "sweep" => Sweep(SweepFeature),
            "wrap" => Wrap(WrapFeature),
            "fillet" => Fillet(FilletFeature),
            "chamfer" => Chamfer(ChamferFeature),
            "shell" => Shell(ShellFeature),
            "move_face" => MoveFace(MoveFaceFeature),
            "delete_face" => DeleteFace(DeleteFaceFeature),
            "boolean" => Boolean(BooleanFeature),
            "linear_pattern" => LinearPattern(LinearPatternFeature),
            "circular_pattern" => CircularPattern(CircularPatternFeature),
            "curve_pattern" => CurvePattern(CurvePatternFeature),
            "instance_pattern" => InstancePattern(InstancePatternFeature),
            "derive_part" => DerivePart(DerivePartFeature),
            "delete_body" => DeleteBody(DeletePartFeature),
            "hole" => Hole(HoleFeature),
            "surface_mark" => SurfaceMark(SurfaceMarkFeature),
            "transform" => Transform(TransformFeature),
            "mirror" => Mirror(MirrorFeature),
            "split" => Split(SplitFeature),
            "variable" => Variable(VariableFeature),
            "helix" => Helix(HelixFeature),
            "import_step" => ImportStep(ImportStepFeature),
            "sheet_metal_start" => SheetMetalStart(SheetMetalStartFeature),
            "sheet_edge_flange" => SheetEdgeFlange(SheetEdgeFlangeFeature),
            "sheet_bend" => SheetBend(SheetBendFeature),
            "sheet_metal_end" => SheetMetalEnd(SheetMetalEndFeature),
        )
    }
}

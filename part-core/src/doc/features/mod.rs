//! Part features: the base fields, the 28 payload structs and the union the
//! document stores.

pub mod hole;
pub mod patterns;
pub mod sheet;
pub mod structs;
pub mod swept;
pub mod transform;

use serde::{Deserialize, Serialize};

pub use hole::{HoleFeatureDef, ThreadSpec};
pub use patterns::{CircularPatternDef, CurvePatternDef, InstancePatternDef, LinearPatternDef};
pub use sheet::{SheetEdgeFlangeFeatureDef, SheetMetalEndFeatureDef, SheetMetalStartFeatureDef};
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
    DeleteBody(DeletePartFeature),
    Hole(HoleFeature),
    Transform(TransformFeature),
    Mirror(MirrorFeature),
    Split(SplitFeature),
    Variable(VariableFeature),
    Helix(HelixFeature),
    ImportStep(ImportStepFeature),
    SheetMetalStart(SheetMetalStartFeature),
    SheetEdgeFlange(SheetEdgeFlangeFeature),
    SheetMetalEnd(SheetMetalEndFeature),
}

macro_rules! feature_dispatch {
    ($value:expr, $f:ident => $body:expr) => {
        match $value {
            PartFeature::Origin($f) => $body,
            PartFeature::Sketch($f) => $body,
            PartFeature::Plane($f) => $body,
            PartFeature::Extrude($f) => $body,
            PartFeature::Revolve($f) => $body,
            PartFeature::Sweep($f) => $body,
            PartFeature::Wrap($f) => $body,
            PartFeature::Fillet($f) => $body,
            PartFeature::Chamfer($f) => $body,
            PartFeature::Shell($f) => $body,
            PartFeature::MoveFace($f) => $body,
            PartFeature::DeleteFace($f) => $body,
            PartFeature::Boolean($f) => $body,
            PartFeature::LinearPattern($f) => $body,
            PartFeature::CircularPattern($f) => $body,
            PartFeature::CurvePattern($f) => $body,
            PartFeature::InstancePattern($f) => $body,
            PartFeature::DeleteBody($f) => $body,
            PartFeature::Hole($f) => $body,
            PartFeature::Transform($f) => $body,
            PartFeature::Mirror($f) => $body,
            PartFeature::Split($f) => $body,
            PartFeature::Variable($f) => $body,
            PartFeature::Helix($f) => $body,
            PartFeature::ImportStep($f) => $body,
            PartFeature::SheetMetalStart($f) => $body,
            PartFeature::SheetEdgeFlange($f) => $body,
            PartFeature::SheetMetalEnd($f) => $body,
        }
    };
}

/// The base fields every feature carries, read or written through one match.
/// Reducers work on the union, so a `kind` or `label` write does not need its
/// own arm per payload type.
impl PartFeature {
    pub fn id(&self) -> &str {
        feature_dispatch!(self, f => &f.id)
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Self::Origin(_) => "origin",
            Self::Sketch(_) => "sketch",
            Self::Plane(_) => "plane",
            Self::Extrude(_) => "extrude",
            Self::Revolve(_) => "revolve",
            Self::Sweep(_) => "sweep",
            Self::Wrap(_) => "wrap",
            Self::Fillet(_) => "fillet",
            Self::Chamfer(_) => "chamfer",
            Self::Shell(_) => "shell",
            Self::MoveFace(_) => "move_face",
            Self::DeleteFace(_) => "delete_face",
            Self::Boolean(_) => "boolean",
            Self::LinearPattern(_) => "linear_pattern",
            Self::CircularPattern(_) => "circular_pattern",
            Self::CurvePattern(_) => "curve_pattern",
            Self::InstancePattern(_) => "instance_pattern",
            Self::DeleteBody(_) => "delete_body",
            Self::Hole(_) => "hole",
            Self::Transform(_) => "transform",
            Self::Mirror(_) => "mirror",
            Self::Split(_) => "split",
            Self::Variable(_) => "variable",
            Self::Helix(_) => "helix",
            Self::ImportStep(_) => "import_step",
            Self::SheetMetalStart(_) => "sheet_metal_start",
            Self::SheetEdgeFlange(_) => "sheet_edge_flange",
            Self::SheetMetalEnd(_) => "sheet_metal_end",
        }
    }

    pub fn label(&self) -> Option<&str> {
        feature_dispatch!(self, f => f.label.as_deref())
    }

    pub fn set_label(&mut self, label: Option<String>) {
        feature_dispatch!(self, f => f.label = label)
    }

    /// Absent means visible.
    pub fn visible(&self) -> Option<bool> {
        feature_dispatch!(self, f => f.visible)
    }

    pub fn set_visible(&mut self, visible: Option<bool>) {
        feature_dispatch!(self, f => f.visible = visible)
    }

    /// Absent or false means active.
    pub fn suppressed(&self) -> bool {
        feature_dispatch!(self, f => f.suppressed == Some(true))
    }

    pub fn set_suppressed(&mut self, suppressed: bool) {
        feature_dispatch!(self, f => f.suppressed = if suppressed { Some(true) } else { None })
    }

    /// The one-shot consume auto-hide stamp; only sketch-class features carry
    /// it, and the others answer absent so a caller never invents the key.
    pub fn auto_hidden(&self) -> Option<bool> {
        match self {
            Self::Sketch(f) => f.auto_hidden,
            Self::Helix(f) => f.auto_hidden,
            _ => None,
        }
    }

    pub fn set_auto_hidden(&mut self, hidden: bool) {
        match self {
            Self::Sketch(f) => f.auto_hidden = Some(hidden),
            Self::Helix(f) => f.auto_hidden = Some(hidden),
            _ => {}
        }
    }

    /// A sketch is the only feature the plane, entity and constraint appliers
    /// edit; `findSketchFeature` is this predicate in TypeScript.
    pub fn as_sketch(&self) -> Option<&SketchFeature> {
        match self {
            Self::Sketch(feature) => Some(feature),
            _ => None,
        }
    }

    pub fn as_sketch_mut(&mut self) -> Option<&mut SketchFeature> {
        match self {
            Self::Sketch(feature) => Some(feature),
            _ => None,
        }
    }

    /// Sketch-class geometry: a sketch or a helix, drawn and consumed alike.
    pub fn is_sketch_class(&self) -> bool {
        matches!(self, Self::Sketch(_) | Self::Helix(_))
    }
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
            "delete_body" => DeleteBody(DeletePartFeature),
            "hole" => Hole(HoleFeature),
            "transform" => Transform(TransformFeature),
            "mirror" => Mirror(MirrorFeature),
            "split" => Split(SplitFeature),
            "variable" => Variable(VariableFeature),
            "helix" => Helix(HelixFeature),
            "import_step" => ImportStep(ImportStepFeature),
            "sheet_metal_start" => SheetMetalStart(SheetMetalStartFeature),
            "sheet_edge_flange" => SheetEdgeFlange(SheetEdgeFlangeFeature),
            "sheet_metal_end" => SheetMetalEnd(SheetMetalEndFeature),
        )
    }
}

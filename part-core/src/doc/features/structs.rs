//! The 29 feature structs. Each carries the four base fields itself rather than
//! flattening them, because `deny_unknown_fields` and `flatten` cannot combine.

use serde::{Deserialize, Serialize};

use crate::doc::plane::PlaneDef;
use crate::doc::sketch_data::{PartConstraint, PartEntityDef};
use crate::doc::PlaneTransform;
use crate::kinds::SheetView;
use crate::kinds::{
    BooleanFeatureKind, ChamferFeatureKind, CircularPatternFeatureKind, CurvePatternFeatureKind,
    DeleteFaceFeatureKind, DeletePartFeatureKind, DerivePartFeatureKind, ExtrudeFeatureKind,
    FilletFeatureKind, FrameRule, HelixFeatureKind, HoleFeatureKind, ImportStepFeatureKind,
    InstancePatternFeatureKind, LinearPatternFeatureKind, MirrorFeatureKind, MoveFaceFeatureKind,
    OriginFeatureKind, PlaneFeatureKind, RevolveFeatureKind, SheetBendFeatureKind,
    SheetEdgeFlangeFeatureKind, SheetMetalEndFeatureKind, SheetMetalStartFeatureKind,
    ShellFeatureKind, SketchFeatureKind, SplitFeatureKind, SurfaceMarkFeatureKind,
    SweepFeatureKind, TransformFeatureKind, VariableFeatureKind, WrapFeatureKind,
};
use crate::shared::{NumberOrExpr, Ref};

use super::derive::DerivePartDef;
use super::hole::HoleFeatureDef;
use super::mark::SurfaceMarkFeatureDef;
use super::patterns::{CircularPatternDef, CurvePatternDef, InstancePatternDef, LinearPatternDef};
use super::sheet::{
    SheetBendFeatureDef, SheetEdgeFlangeFeatureDef, SheetMetalEndFeatureDef,
    SheetMetalStartFeatureDef,
};
use super::swept::{
    BooleanFeatureDef, ChamferFeatureDef, DeleteFaceFeatureDef, DeletePartFeatureDef,
    ExtrudeFeatureDef, FilletFeatureDef, MoveFaceFeatureDef, RevolveFeatureDef, ShellFeatureDef,
    SweepFeatureDef, WrapFeatureDef,
};
use super::transform::{
    HelixFeatureDef, MirrorFeatureDef, SplitFeatureDef, TransformFeatureDef, VariableFeatureDef,
};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct OriginFeature {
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
    pub kind: OriginFeatureKind,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SketchFeature {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub suppressed: Option<bool>,
    pub kind: SketchFeatureKind,
    /// A query string naming the sketch plane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plane: Option<Ref>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub entities: Option<Vec<PartEntityDef>>,
    /// The solved entity parameters. The write-back owns this table.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub initial: Option<std::collections::BTreeMap<String, Vec<f64>>>,
    /// The frame this sketch resolved to when its edit last ended. Derived (the
    /// write-back owns it, like `initial`) and display-only: it places a sketch
    /// whose plane no longer resolves, it never feeds the build.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub edit_frame: Option<PlaneTransform>,
    /// A sketch saved before the world-up frame rule keeps the old axes when
    /// this says `legacy`. Absent means the world-up rule; a plane re-pick
    /// clears the stamp. Authored state, not a solve write-back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub frame_rule: Option<FrameRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub constraints: Option<Vec<PartConstraint>>,
    /// The one-shot consume auto-hide is spent; `visible` alone decides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_hidden: Option<bool>,
    /// A transient solve-only hint: the entity just dragged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub drag_anchor: Option<Ref>,
    /// A legacy consume stamp real documents still carry. It is not part of the
    /// authored surface, so the generated type and schema leave it out; the
    /// loader settles it before the typed document is used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(skip))]
    #[cfg_attr(test, schemars(skip))]
    pub auto_hidden_by: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct PlaneFeature {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub suppressed: Option<bool>,
    pub kind: PlaneFeatureKind,
    /// A builtin reference plane is just `{id, kind}` and carries no definition.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub definition: Option<PlaneDef>,
    /// A derived plane saved before the world-up frame rule keeps its old axes
    /// as the primary frame (so non-sketch consumers do not move) when this
    /// says `legacy`; the new world-up frame is still stored for new sketches
    /// and a plane re-definition drops the stamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub frame_rule: Option<FrameRule>,
}

macro_rules! payload_feature {
    ($(#[$meta:meta])* $name:ident, $kind_ty:ty, $field:ident: $def:ty) => {
        $(#[$meta])*
        #[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
        #[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
        #[serde(deny_unknown_fields)]
        pub struct $name {
            pub id: String,
            #[serde(default, skip_serializing_if = "Option::is_none")]
            #[cfg_attr(test, ts(optional))]
            pub label: Option<String>,
            #[serde(default, skip_serializing_if = "Option::is_none")]
            #[cfg_attr(test, ts(optional))]
            pub visible: Option<bool>,
            #[serde(default, skip_serializing_if = "Option::is_none")]
            #[cfg_attr(test, ts(optional))]
            pub suppressed: Option<bool>,
            pub kind: $kind_ty,
            pub $field: $def,
        }
    };
}

payload_feature!(ExtrudeFeature, ExtrudeFeatureKind, extrude: ExtrudeFeatureDef);
payload_feature!(RevolveFeature, RevolveFeatureKind, revolve: RevolveFeatureDef);
payload_feature!(SweepFeature, SweepFeatureKind, sweep: SweepFeatureDef);
payload_feature!(WrapFeature, WrapFeatureKind, wrap: WrapFeatureDef);
payload_feature!(FilletFeature, FilletFeatureKind, fillet: FilletFeatureDef);
payload_feature!(ChamferFeature, ChamferFeatureKind, chamfer: ChamferFeatureDef);
payload_feature!(ShellFeature, ShellFeatureKind, shell: ShellFeatureDef);
payload_feature!(MoveFaceFeature, MoveFaceFeatureKind, move_face: MoveFaceFeatureDef);
payload_feature!(DeleteFaceFeature, DeleteFaceFeatureKind, delete_face: DeleteFaceFeatureDef);
payload_feature!(BooleanFeature, BooleanFeatureKind, boolean: BooleanFeatureDef);
payload_feature!(LinearPatternFeature, LinearPatternFeatureKind, linear_pattern: LinearPatternDef);
payload_feature!(CircularPatternFeature, CircularPatternFeatureKind, circular_pattern: CircularPatternDef);
payload_feature!(CurvePatternFeature, CurvePatternFeatureKind, curve_pattern: CurvePatternDef);
payload_feature!(InstancePatternFeature, InstancePatternFeatureKind, instance_pattern: InstancePatternDef);
payload_feature!(DerivePartFeature, DerivePartFeatureKind, derive_part: DerivePartDef);
payload_feature!(DeletePartFeature, DeletePartFeatureKind, delete_body: DeletePartFeatureDef);
payload_feature!(HoleFeature, HoleFeatureKind, hole: HoleFeatureDef);
payload_feature!(SurfaceMarkFeature, SurfaceMarkFeatureKind, surface_mark: SurfaceMarkFeatureDef);
payload_feature!(TransformFeature, TransformFeatureKind, transform: TransformFeatureDef);
payload_feature!(MirrorFeature, MirrorFeatureKind, mirror: MirrorFeatureDef);
payload_feature!(SplitFeature, SplitFeatureKind, split: SplitFeatureDef);
payload_feature!(VariableFeature, VariableFeatureKind, variable: VariableFeatureDef);

// Helix carries the sketch-class show stamp beside its payload, so it does not
// fit the one-field macro.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct HelixFeature {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub suppressed: Option<bool>,
    pub kind: HelixFeatureKind,
    pub helix: HelixFeatureDef,
    /// Showing a consumed helix spends the one-shot hide.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_hidden: Option<bool>,
}

// Import reads its own flat fields: there is no sub-definition.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ImportStepFeature {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub suppressed: Option<bool>,
    pub kind: ImportStepFeatureKind,
    /// The file registry entry holding this import's STEP bytes.
    pub file_id: String,
    /// A uniform scale, evaluated as a math expression.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub scale: Option<NumberOrExpr>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SheetMetalStartFeature {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub suppressed: Option<bool>,
    pub kind: SheetMetalStartFeatureKind,
    /// The flat-view toggle; the kernel never reads it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub sheet_view: Option<SheetView>,
    pub sheet_metal_start: SheetMetalStartFeatureDef,
}

payload_feature!(SheetEdgeFlangeFeature, SheetEdgeFlangeFeatureKind, sheet_edge_flange: SheetEdgeFlangeFeatureDef);
payload_feature!(SheetBendFeature, SheetBendFeatureKind, sheet_bend: SheetBendFeatureDef);
payload_feature!(SheetMetalEndFeature, SheetMetalEndFeatureKind, sheet_metal_end: SheetMetalEndFeatureDef);

// The feature union. Untagged on purpose: each struct's own single-variant
// `kind` field is the discriminator, so the generated TypeScript is the same
// union of structs the document surface had.

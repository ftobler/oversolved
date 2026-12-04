//! The part mutation vocabulary, one module per family.
//!
//! Every change to a part document is one of these values. A reducer is pure
//! over `(doc, payload, context)`: it either produces the whole change or
//! refuses before touching the document, exactly as the TypeScript appliers did
//! during the family-by-family port. The enum's spellings are the TypeScript
//! `Mutation` union's, so a journaled payload crosses unchanged.
//!
//! The document crosses as raw JSON (`serde_json::Value`), the same surface the
//! TypeScript appliers moved: a stored row may be a legacy shape the loader
//! heals before it reaches an editor, and the editor's own fixtures deliberately
//! carry partial feature records. `PartDoc` stays the schema and the load gate.
//!
//! The reducer writes only the keys the mutation names, but the boundary
//! re-serialises the whole document, so object key order follows `serde_json`'s
//! map order rather than the live object's insertion order. The host reconciles
//! the result into its own object (top-level keys keep their order, arrays merge
//! by `id`), which is what keeps an untouched row's identity and key order.

pub mod admin;
pub mod defs;
pub mod names;
pub mod style;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use doc_core::refusal::Refusal;

use crate::kinds::LengthUnit;

pub use admin::PICK_FIELD_NAMES;

/// A payload number that may arrive as a JSON null. NaN and Infinity cannot
/// cross JSON, so `JSON.stringify` turns them into null; the TypeScript applier
/// refused such a write, and this spelling lets the reducer see that same
/// "not a finite number" input instead of failing the whole payload.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NullableNumber(pub Option<f64>);

impl Serialize for NullableNumber {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self.0 {
            Some(value) => serializer.serialize_f64(value),
            None => serializer.serialize_none(),
        }
    }
}

impl<'de> Deserialize<'de> for NullableNumber {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Option::<f64>::deserialize(deserializer).map(Self)
    }
}

#[cfg(test)]
impl schemars::JsonSchema for NullableNumber {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "NullableNumber".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "part_core::mutations::NullableNumber".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({ "type": "number" })
    }
}

/// An optional payload field whose explicit null is kept apart from its
/// absence. The feature-definition reducers read the two differently, as the
/// TypeScript appliers did: an absent key writes nothing, a null or empty one
/// clears. A plain `Option<Value>` folds a null into None.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Given(pub Option<Value>);

impl Given {
    pub fn absent(&self) -> bool {
        self.0.is_none()
    }
}

impl Serialize for Given {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match &self.0 {
            Some(value) => value.serialize(serializer),
            None => serializer.serialize_none(),
        }
    }
}

impl<'de> Deserialize<'de> for Given {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        // Only a present key reaches this; an absent one is the field default.
        Value::deserialize(deserializer).map(|value| Self(Some(value)))
    }
}

#[cfg(test)]
impl schemars::JsonSchema for Given {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "Given".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "part_core::mutations::Given".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({})
    }
}

/// A field the catalog lists as required whose absence the reducer still reads
/// as a quiet no-op, as the TypeScript applier read `undefined`: a setter's
/// value, a remove's index, a revolve's angle and axis. A missing key and a
/// null both arrive as `Value::Null`. It reads through `deserialize_option`,
/// which is the path serde takes for a missing field, so the schema keeps the
/// field required where a `#[serde(default)]` would mark it optional.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Lenient(pub Value);

impl Serialize for Lenient {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for Lenient {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct LenientVisitor;

        impl<'de> serde::de::Visitor<'de> for LenientVisitor {
            type Value = Lenient;

            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("any JSON value")
            }

            fn visit_none<E: serde::de::Error>(self) -> Result<Lenient, E> {
                Ok(Lenient(Value::Null))
            }

            fn visit_unit<E: serde::de::Error>(self) -> Result<Lenient, E> {
                Ok(Lenient(Value::Null))
            }

            fn visit_some<D: serde::Deserializer<'de>>(
                self,
                deserializer: D,
            ) -> Result<Lenient, D::Error> {
                Value::deserialize(deserializer).map(Lenient)
            }
        }

        deserializer.deserialize_option(LenientVisitor)
    }
}

#[cfg(test)]
impl schemars::JsonSchema for Lenient {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "Lenient".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "part_core::mutations::Lenient".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({})
    }
}

/// The read-only document facts a reducer may consult. The TypeScript host
/// derives them from the same document before the apply, so a family's reducer
/// never calls back into the host to decide what the document means.
///
/// `consumed_sketch_ids` and `visible_feature_ids` are the consumed-sketch rule
/// (`utils/query/consumedSketches.ts`) and the derived visibility rule
/// (`utils/featureVisibility.ts`). Those two derivations stay with the query and
/// viewport code for now; the visibility reducers consume their answer here.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct PartContext {
    pub consumed_sketch_ids: Vec<String>,
    pub visible_feature_ids: Vec<String>,
}

impl PartContext {
    pub fn has_consumed(&self, id: &str) -> bool {
        self.consumed_sketch_ids.iter().any(|held| held == id)
    }

    pub fn has_visible(&self, id: &str) -> bool {
        self.visible_feature_ids.iter().any(|held| held == id)
    }
}

/// One replayable part change, tagged by `type`.
///
/// Field names are the TypeScript payload's, because the journal and the drive
/// exchange that spelling. A field the TypeScript union marks optional is an
/// `Option` that serialises by omission.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
// One mutation is parsed per dispatch and dropped after it applies, so the
// size of the widest add (a pattern's inline fields) costs nothing; boxing
// the variants would only obscure the serde shape the catalog is generated from.
#[allow(clippy::large_enum_variant)]
pub enum PartMutation {
    // ─── part style ───
    /// Rename a part (the `bodyId` field names the stored part).
    RenamePart { body_id: String, name: String },
    /// Set a part colour.
    SetPartColor { body_id: String, color: String },
    /// Set a part transparency.
    SetPartTransparency {
        body_id: String,
        transparency: NullableNumber,
    },
    /// Set a part metalness.
    SetPartMetalness {
        body_id: String,
        metalness: NullableNumber,
    },
    /// Set a part roughness.
    SetPartRoughness {
        body_id: String,
        roughness: NullableNumber,
    },
    /// Set a part transmission.
    SetPartTransmission {
        body_id: String,
        transmission: NullableNumber,
    },
    /// Show or hide a part.
    SetBodyVisibility { body_id: String, visible: bool },

    // ─── feature administration ───
    /// Move a sketch to another plane.
    SetFeaturePlane { feature_id: String, plane: String },
    /// Add a sketch feature, optionally on a plane.
    AddSketch {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        plane: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
    },
    /// Delete a feature; dependents stay and report the missing input.
    DeleteFeature { feature_id: String },
    /// Show or hide a feature.
    SetFeatureVisibility { feature_id: String, visible: bool },
    /// Add a construction plane feature.
    AddPlane {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        definition: Option<serde_json::Value>,
        /// Insert the new plane directly above this feature.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
    },
    /// Set one field of a construction plane definition.
    SetPlaneDefinitionField {
        feature_id: String,
        field: String,
        value: serde_json::Value,
    },
    /// Rename a feature.
    RenameFeature { feature_id: String, label: String },
    /// Toggle every sketch plane overlay.
    ToggleSketchPlaneVisibility,
    /// Toggle every construction plane overlay.
    TogglePlaneVisibility,
    /// Move a feature to an absolute index in the log, or directly before or
    /// after another feature.
    ReorderFeatures {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to_index: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        after: Option<String>,
    },
    /// Reorder one pick field of a feature.
    ReorderPickField {
        feature_id: String,
        field: String,
        from_index: i64,
        to_index: i64,
    },
    /// Empty one pick field of a feature in a single undo step.
    ClearPickField { feature_id: String, field: String },
    /// Suppress or unsuppress a feature.
    SetFeatureSuppression {
        feature_id: String,
        suppressed: bool,
    },
    /// Set the unit the document's stored numbers are written in.
    SetLengthUnit { unit: LengthUnit },

    // ─── feature definitions ───
    //
    // Optional definition fields are `Given` so an explicit null (the clear)
    // reaches the reducer apart from an absent key. A field the catalog lists
    // as required but whose absence the reducer reads as a no-op (an index, a
    // setter value, a revolve angle or axis) defaults to null and stays
    // required in the schema.
    /// Extrude a sketch along its plane normal, optionally with its direction, termination, operation and merge target.
    AddExtrude {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        sketch_query: String,
        #[serde(default, skip_serializing_if = "Given::absent")]
        distance: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        taper: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        twist: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        termination: Given,
        #[serde(default, rename = "up_to", skip_serializing_if = "Given::absent")]
        up_to: Given,
        #[serde(
            default,
            rename = "up_to_offset",
            skip_serializing_if = "Given::absent"
        )]
        up_to_offset: Given,
        #[serde(default, rename = "up_to_start", skip_serializing_if = "Given::absent")]
        up_to_start: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(
            default,
            rename = "merge_target",
            skip_serializing_if = "Given::absent"
        )]
        merge_target: Given,
    },
    /// Set one extrude field (distance, direction, operation, ...).
    SetExtrudeField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a profile sketch to an extrude.
    AddExtrudeProfile {
        feature_id: String,
        sketch_query: String,
    },
    /// Remove a profile from an extrude by index.
    RemoveExtrudeProfile { feature_id: String, index: Lenient },
    /// Revolve a sketch about a picked axis, optionally with its direction, operation and merge target.
    AddRevolve {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        sketch_query: String,
        angle: Lenient,
        axis: Lenient,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(
            default,
            rename = "merge_target",
            skip_serializing_if = "Given::absent"
        )]
        merge_target: Given,
    },
    /// Set one revolve field.
    SetRevolveField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Wrap a sketch footprint onto a cylinder, cone, sphere or torus face and add or cut it by a height.
    AddWrap {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        sketch_query: String,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        height: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(
            default,
            rename = "merge_target",
            skip_serializing_if = "Given::absent"
        )]
        merge_target: Given,
    },
    /// Set one wrap field (target, height, operation, merge_target).
    SetWrapField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a profile sketch to a revolve.
    AddRevolveProfile {
        feature_id: String,
        sketch_query: String,
    },
    /// Remove a profile from a revolve by index.
    RemoveRevolveProfile { feature_id: String, index: Lenient },
    /// Sweep a profile sketch along a path sketch, carrying the profile's holes, optionally with its transition, multisection, operation and merge target.
    AddSweep {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        sketch_query: String,
        path_query: String,
        #[serde(default, skip_serializing_if = "Given::absent")]
        transition: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        multisection: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(
            default,
            rename = "merge_target",
            skip_serializing_if = "Given::absent"
        )]
        merge_target: Given,
    },
    /// Set one sweep field.
    SetSweepField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a profile sketch to a sweep.
    AddSweepProfile {
        feature_id: String,
        sketch_query: String,
    },
    /// Remove a sweep profile by index.
    RemoveSweepProfile { feature_id: String, index: Lenient },
    /// Add a path sketch to a sweep.
    AddSweepPath {
        feature_id: String,
        path_query: String,
    },
    /// Remove a sweep path by index.
    RemoveSweepPath { feature_id: String, index: Lenient },
    /// Import a STEP file as a feature.
    AddImportStep {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        file_id: String,
        #[serde(default, skip_serializing_if = "Given::absent")]
        scale: Given,
    },
    /// Add a fillet feature, optionally with its edges and radius in the same call.
    AddFillet {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        edges: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        radius: Given,
    },
    /// Add a chamfer feature, optionally with its edges, distance and kind in the same call.
    AddChamfer {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        edges: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        distance: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        kind: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        distance2: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        reverse: Given,
    },
    /// Set one fillet field, e.g. radius.
    SetFilletField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Set one chamfer field, e.g. distance.
    SetChamferField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add an edge to fillet.
    AddFilletEdge {
        feature_id: String,
        edge_query: String,
    },
    /// Remove a fillet edge by index.
    RemoveFilletEdge { feature_id: String, index: Lenient },
    /// Add an edge to chamfer.
    AddChamferEdge {
        feature_id: String,
        edge_query: String,
    },
    /// Remove a chamfer edge by index.
    RemoveChamferEdge { feature_id: String, index: Lenient },
    /// Add a shell feature, optionally with its removed faces, thickness, direction and join in the same call.
    AddShell {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        faces: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        thickness: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        join: Given,
    },
    /// Set one shell field, e.g. thickness.
    SetShellField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a face to remove in a shell.
    AddShellFace {
        feature_id: String,
        face_query: String,
    },
    /// Remove a shell face pick by index.
    RemoveShellFace { feature_id: String, index: Lenient },
    /// Add a move-face feature, optionally with its faces and distance in the same call.
    AddMoveFace {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        faces: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        distance: Given,
    },
    /// Set one move-face field.
    SetMoveFaceField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a face for move-face.
    AddMoveFaceRef {
        feature_id: String,
        face_query: String,
    },
    /// Remove a move-face pick by index.
    RemoveMoveFaceRef { feature_id: String, index: Lenient },
    /// Add a delete-face feature, optionally naming faces.
    AddDeleteFace {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        faces: Given,
    },
    /// Add a face to delete.
    AddDeleteFaceRef {
        feature_id: String,
        face_query: String,
    },
    /// Remove a delete-face pick by index.
    RemoveDeleteFaceRef { feature_id: String, index: Lenient },
    /// Add a boolean feature, optionally with its operation, target, tools, keep_tools and clearance in the same call.
    AddBoolean {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        tools: Given,
        #[serde(default, rename = "keep_tools", skip_serializing_if = "Given::absent")]
        keep_tools: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        clearance: Given,
    },
    /// Set one boolean field, e.g. operation.
    SetBooleanField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add one part to a boolean: the first pick of an empty union becomes its base (target), later picks are tools.
    AddBooleanTool { feature_id: String, tool: String },
    /// Remove a part from a boolean; removing a union base promotes the next part in its list.
    RemoveBooleanTool { feature_id: String, tool: String },
    /// Add a linear pattern of a part or one earlier feature, optionally along a second direction.
    #[serde(rename_all = "snake_case")]
    AddLinearPattern {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        subject: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_features: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_feature: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        count: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        centered: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        skip: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        pitch: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_mode: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_query: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        invert: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        second_direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        count_2: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        centered_2: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        pitch_2: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_2_mode: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_2: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_2_query: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        invert_2: Given,
    },
    /// Set one linear pattern field, e.g. count, pitch or second direction.
    SetLinearPatternField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a circular pattern of a part or one earlier feature, optionally with its angle.
    #[serde(rename_all = "snake_case")]
    AddCircularPattern {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        subject: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_features: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_feature: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        count: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        centered: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        skip: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        equal_spacing: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        axis: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        axis_origin: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        axis_direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        invert_axis: Given,
    },
    /// Set one circular pattern field, e.g. count, angle or axis.
    SetCircularPatternField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a curve pattern of a part or one earlier feature along a path.
    #[serde(rename_all = "snake_case")]
    AddCurvePattern {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        subject: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_features: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_feature: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target_body: Given,
        /// The TypeScript applier defaulted a missing path to none, so a
        /// missing key is the empty path here too.
        #[serde(rename = "pathQuery")]
        path_query: Lenient,
        #[serde(default, skip_serializing_if = "Given::absent")]
        count: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        spacing: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        distance: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        reverse: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        orientation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        normal_ref: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        skip: Given,
    },
    /// Set one curve pattern field, e.g. count, spacing, distance or orientation.
    SetCurvePatternField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a path curve to a curve pattern.
    AddCurvePatternPath {
        feature_id: String,
        path_query: String,
    },
    /// Remove a curve pattern path by index.
    RemoveCurvePatternPath { feature_id: String, index: Lenient },
    /// Add an instance pattern: copy the source onto a list of points.
    #[serde(rename_all = "snake_case")]
    AddInstancePattern {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        subject: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_features: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_feature: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        sketch: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        targets: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        reference: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        orientation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        reverse_normal: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        skip: Given,
    },
    /// Set one instance pattern field, e.g. targets, reference or orientation.
    SetInstancePatternField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a target pick to an instance pattern.
    AddInstancePatternTarget {
        feature_id: String,
        target_query: String,
    },
    /// Remove an instance pattern target by index.
    RemoveInstancePatternTarget { feature_id: String, index: Lenient },
    /// Add a pattern of a part or one earlier feature. Deprecated: use add_linear_pattern or add_circular_pattern.
    #[serde(rename_all = "snake_case")]
    AddPattern {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        subject: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_features: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_feature: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        mode: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        count: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        centered: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        centered_x: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        centered_y: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        skip: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        pitch: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_query: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        invert: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        count_x: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        count_y: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        pitch_x: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        pitch_y: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_x: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_x_query: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        invert_x: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_y: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction_y_query: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        invert_y: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        step_angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        axis: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        axis_origin: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        axis_direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        invert_axis: Given,
    },
    /// Add a source feature to a feature pattern (toggles an already-listed source out).
    AddPatternSource {
        feature_id: String,
        source_feature: String,
    },
    /// Remove a pattern source by index.
    RemovePatternSource { feature_id: String, index: Lenient },
    /// Add a delete-part feature, optionally naming parts.
    AddDeleteBody {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        bodies: Given,
    },
    /// Add a part to delete.
    AddDeleteBodyRef {
        feature_id: String,
        body_query: String,
    },
    /// Remove a delete-part pick by index.
    RemoveDeleteBodyRef { feature_id: String, index: Lenient },
    /// Add a hole feature, optionally configured in the same call.
    #[serde(rename_all = "snake_case")]
    AddHole {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        sketch: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        diameter: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        depth_mode: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        depth: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        style: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        cb_diameter: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        cb_depth: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        cs_angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        tip: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        tip_angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        thread: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        thread_depth: Given,
    },
    /// Set one hole field, e.g. diameter or depth.
    SetHoleField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a transform feature, optionally with its parts, operation, translation, rotation and scale in the same call.
    #[serde(rename_all = "snake_case")]
    AddTransform {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        bodies: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        operation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        translation: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        translation_from: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        translation_to: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        rotation_angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        rotation_euler: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        rotation_axis_origin: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        rotation_axis_direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        rotation_axis: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        scale: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        scale_center: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        scale_center_from: Given,
    },
    /// Set one transform field.
    SetTransformField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a part to a transform.
    AddTransformBody {
        feature_id: String,
        body_query: String,
    },
    /// Remove a transform part by index.
    RemoveTransformBody { feature_id: String, index: Lenient },
    /// Add a mirror feature, optionally with its subject, picks, plane and merge flags.
    #[serde(rename_all = "snake_case")]
    AddMirror {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        subject: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        source_features: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        target_body: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        plane: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        keep_original: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        merge: Given,
    },
    /// Set one mirror field.
    SetMirrorField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a source feature to a feature-subject mirror (toggles an already-listed source out).
    AddMirrorSource {
        feature_id: String,
        source_feature: String,
    },
    /// Remove a mirror source by index.
    RemoveMirrorSource { feature_id: String, index: Lenient },
    /// Add a split feature, optionally with its parts, plane and kept side.
    AddSplit {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        bodies: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        plane: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        keep: Given,
    },
    /// Set one split field, e.g. plane or keep.
    SetSplitField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a part to a split.
    AddSplitBody {
        feature_id: String,
        body_query: String,
    },
    /// Remove a split part by index.
    RemoveSplitBody { feature_id: String, index: Lenient },
    /// Add an edge flange to a tracked sheet: outline edges, length, angle and direction.
    #[serde(rename_all = "snake_case")]
    AddSheetEdgeFlange {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        edges: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        length: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        length_ref: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        radius: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        k: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        position: Given,
    },
    /// Set one edge-flange field, e.g. length, angle or direction.
    SetSheetEdgeFlangeField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add an outline edge to an edge flange (toggles an already-listed edge out).
    AddSheetEdgeFlangeEdge {
        feature_id: String,
        edge_query: String,
    },
    /// Remove an edge-flange edge by index.
    RemoveSheetEdgeFlangeEdge { feature_id: String, index: Lenient },
    /// Convert a body to sheet metal from a fixed face.
    #[serde(rename_all = "snake_case")]
    AddSheetMetalStart {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        fixed_face: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        thickness: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        k_factor: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        default_radius: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        rips: Given,
    },
    /// Set one Convert field, e.g. thickness or k_factor.
    SetSheetMetalStartField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Set the Convert view (folded or flat).
    SetSheetView { feature_id: String, view: String },
    /// End a tracked sheet, frozen at End or recognized on the final body.
    AddSheetMetalEnd {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        start: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        flat: Given,
    },
    /// Set one End field, e.g. flat.
    SetSheetMetalEndField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a variable feature, optionally with its expression in the same call.
    AddVariable {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        expression: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        value: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        unit: Given,
    },
    /// Set one variable field, e.g. expression.
    SetVariableField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a helix feature, optionally from a picked reference and with its fields in the same call.
    #[serde(rename_all = "snake_case")]
    AddHelix {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        reference: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        radius_mode: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        mode: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        hand: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        height_from_reference: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        radius: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        pitch: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        turns: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        height: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        helix_angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        offset: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        start_angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        auto_hidden: Given,
    },
    /// Set one helix field.
    SetHelixField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
}

impl PartMutation {
    /// The no-op classification the session guard reads. Exhaustive on purpose:
    /// a new mutation kind states its classification rather than inherits one.
    pub fn idempotent(&self) -> bool {
        match self {
            Self::RenamePart { .. }
            | Self::SetPartColor { .. }
            | Self::SetPartTransparency { .. }
            | Self::SetPartMetalness { .. }
            | Self::SetPartRoughness { .. }
            | Self::SetPartTransmission { .. }
            | Self::SetBodyVisibility { .. }
            | Self::SetFeaturePlane { .. }
            | Self::SetFeatureVisibility { .. }
            | Self::SetPlaneDefinitionField { .. }
            | Self::RenameFeature { .. }
            | Self::ReorderFeatures { .. }
            | Self::ReorderPickField { .. }
            | Self::ClearPickField { .. }
            | Self::SetFeatureSuppression { .. }
            | Self::SetLengthUnit { .. } => true,
            Self::AddSketch { .. }
            | Self::DeleteFeature { .. }
            | Self::AddPlane { .. }
            | Self::ToggleSketchPlaneVisibility
            | Self::TogglePlaneVisibility => false,
            // A setter may legally write what the field already holds, and a
            // remove-by-index past the end changes nothing.
            Self::SetExtrudeField { .. }
            | Self::SetRevolveField { .. }
            | Self::SetWrapField { .. }
            | Self::SetSweepField { .. }
            | Self::SetFilletField { .. }
            | Self::SetChamferField { .. }
            | Self::SetShellField { .. }
            | Self::SetMoveFaceField { .. }
            | Self::SetBooleanField { .. }
            | Self::SetLinearPatternField { .. }
            | Self::SetCircularPatternField { .. }
            | Self::SetCurvePatternField { .. }
            | Self::SetInstancePatternField { .. }
            | Self::SetHoleField { .. }
            | Self::SetTransformField { .. }
            | Self::SetMirrorField { .. }
            | Self::SetSplitField { .. }
            | Self::SetVariableField { .. }
            | Self::SetHelixField { .. }
            | Self::SetSheetMetalStartField { .. }
            | Self::SetSheetEdgeFlangeField { .. }
            | Self::SetSheetView { .. }
            | Self::SetSheetMetalEndField { .. }
            | Self::RemoveExtrudeProfile { .. }
            | Self::RemoveRevolveProfile { .. }
            | Self::RemoveSweepProfile { .. }
            | Self::RemoveSweepPath { .. }
            | Self::RemoveCurvePatternPath { .. }
            | Self::RemoveInstancePatternTarget { .. }
            | Self::RemoveFilletEdge { .. }
            | Self::RemoveChamferEdge { .. }
            | Self::RemoveSheetEdgeFlangeEdge { .. }
            | Self::RemoveShellFace { .. }
            | Self::RemoveMoveFaceRef { .. }
            | Self::RemoveDeleteFaceRef { .. }
            | Self::RemoveBooleanTool { .. }
            | Self::RemoveDeleteBodyRef { .. }
            | Self::RemoveTransformBody { .. }
            | Self::RemoveSplitBody { .. }
            | Self::RemovePatternSource { .. }
            | Self::RemoveMirrorSource { .. } => true,
            // A creator is total by construction, and a pick toggle always
            // changes its list.
            Self::AddExtrude { .. }
            | Self::AddExtrudeProfile { .. }
            | Self::AddRevolve { .. }
            | Self::AddRevolveProfile { .. }
            | Self::AddWrap { .. }
            | Self::AddSweep { .. }
            | Self::AddSweepProfile { .. }
            | Self::AddSweepPath { .. }
            | Self::AddImportStep { .. }
            | Self::AddFillet { .. }
            | Self::AddChamfer { .. }
            | Self::AddFilletEdge { .. }
            | Self::AddChamferEdge { .. }
            | Self::AddShell { .. }
            | Self::AddShellFace { .. }
            | Self::AddMoveFace { .. }
            | Self::AddMoveFaceRef { .. }
            | Self::AddDeleteFace { .. }
            | Self::AddDeleteFaceRef { .. }
            | Self::AddBoolean { .. }
            | Self::AddBooleanTool { .. }
            | Self::AddLinearPattern { .. }
            | Self::AddCircularPattern { .. }
            | Self::AddCurvePattern { .. }
            | Self::AddCurvePatternPath { .. }
            | Self::AddInstancePattern { .. }
            | Self::AddInstancePatternTarget { .. }
            | Self::AddPattern { .. }
            | Self::AddPatternSource { .. }
            | Self::AddDeleteBody { .. }
            | Self::AddDeleteBodyRef { .. }
            | Self::AddHole { .. }
            | Self::AddTransform { .. }
            | Self::AddTransformBody { .. }
            | Self::AddMirror { .. }
            | Self::AddMirrorSource { .. }
            | Self::AddSplit { .. }
            | Self::AddSplitBody { .. }
            | Self::AddSheetEdgeFlange { .. }
            | Self::AddSheetEdgeFlangeEdge { .. }
            | Self::AddSheetMetalStart { .. }
            | Self::AddSheetMetalEnd { .. }
            | Self::AddVariable { .. }
            | Self::AddHelix { .. } => false,
        }
    }

    /// The payload as the JSON bag the feature-definition reducers read: the
    /// caller's keys, with an explicit null kept apart from an absent key.
    fn payload(&self) -> Map<String, Value> {
        match serde_json::to_value(self) {
            Ok(Value::Object(map)) => map,
            _ => Map::new(),
        }
    }

    /// Apply the change to the document. A refusal leaves `doc` untouched,
    /// because the caller hands the reducer a clone it discards on error.
    pub fn apply(&self, doc: &mut Value, ctx: &PartContext) -> Result<(), Refusal> {
        match self {
            Self::RenamePart { body_id, name } => {
                style::rename_part(doc, body_id, name);
                Ok(())
            }
            Self::SetPartColor { body_id, color } => {
                style::set_part_color(doc, body_id, color);
                Ok(())
            }
            Self::SetPartTransparency {
                body_id,
                transparency,
            } => {
                style::set_part_transparency(doc, body_id, transparency.0);
                Ok(())
            }
            Self::SetPartMetalness { body_id, metalness } => {
                style::set_part_metalness(doc, body_id, metalness.0);
                Ok(())
            }
            Self::SetPartRoughness { body_id, roughness } => {
                style::set_part_roughness(doc, body_id, roughness.0);
                Ok(())
            }
            Self::SetPartTransmission {
                body_id,
                transmission,
            } => {
                style::set_part_transmission(doc, body_id, transmission.0);
                Ok(())
            }
            Self::SetBodyVisibility { body_id, visible } => {
                style::set_part_visibility(doc, body_id, *visible);
                Ok(())
            }
            Self::SetFeaturePlane { feature_id, plane } => {
                admin::set_feature_plane(doc, feature_id, plane);
                Ok(())
            }
            Self::AddSketch {
                feature_id,
                label,
                plane,
                insert_at: _,
            } => {
                admin::add_sketch(doc, feature_id, label.as_deref(), plane.as_deref());
                Ok(())
            }
            Self::DeleteFeature { feature_id } => {
                admin::delete_feature(doc, feature_id);
                Ok(())
            }
            Self::SetFeatureVisibility {
                feature_id,
                visible,
            } => {
                admin::set_feature_visibility(doc, feature_id, *visible, ctx);
                Ok(())
            }
            Self::AddPlane {
                feature_id,
                label,
                definition,
                before,
                insert_at: _,
            } => admin::add_plane(
                doc,
                feature_id,
                label.as_deref(),
                definition.clone(),
                before.as_deref(),
            ),
            Self::SetPlaneDefinitionField {
                feature_id,
                field,
                value,
            } => admin::set_plane_definition_field(doc, feature_id, field, value),
            Self::RenameFeature { feature_id, label } => {
                admin::rename_feature(doc, feature_id, label)
            }
            Self::ToggleSketchPlaneVisibility => {
                admin::toggle_sketch_plane_visibility(doc, ctx);
                Ok(())
            }
            Self::TogglePlaneVisibility => {
                admin::toggle_plane_visibility(doc, ctx);
                Ok(())
            }
            Self::ReorderFeatures {
                feature_id,
                to_index,
                before,
                after,
            } => admin::reorder_features(
                doc,
                feature_id,
                *to_index,
                before.as_deref(),
                after.as_deref(),
            ),
            Self::ReorderPickField {
                feature_id,
                field,
                from_index,
                to_index,
            } => {
                admin::reorder_pick_field(doc, feature_id, field, *from_index, *to_index);
                Ok(())
            }
            Self::ClearPickField { feature_id, field } => {
                admin::clear_pick_field(doc, feature_id, field);
                Ok(())
            }
            Self::SetFeatureSuppression {
                feature_id,
                suppressed,
            } => {
                admin::set_feature_suppression(doc, feature_id, *suppressed);
                Ok(())
            }
            Self::SetLengthUnit { unit } => {
                admin::set_length_unit(doc, *unit);
                Ok(())
            }
            // Every remaining variant is a feature definition; `idempotent()`
            // above is the exhaustive list.
            _ => defs::apply(doc, &self.payload()),
        }
    }
}

/// Parse one mutation payload, for the idempotence query the TypeScript guard
/// still needs while the family tables shrink.
pub fn parse_mutation(json: &str) -> Result<PartMutation, String> {
    serde_json::from_str(json).map_err(|error| format!("the mutation cannot be read: {error}"))
}

/// Apply one mutation to a document text. The returned text is the document
/// re-serialised; the host parses it back into its own object.
pub fn apply_json(
    doc_json: &str,
    mutation_json: &str,
    context_json: &str,
) -> Result<String, String> {
    let mut doc: Value = serde_json::from_str(doc_json)
        .map_err(|error| format!("the part document cannot be read: {error}"))?;
    if !doc.is_object() {
        return Err("the part document must be an object".to_string());
    }
    let mutation = parse_mutation(mutation_json)?;
    let context: PartContext = if context_json.trim().is_empty() {
        PartContext::default()
    } else {
        serde_json::from_str(context_json)
            .map_err(|error| format!("the part context cannot be read: {error}"))?
    };
    mutation.apply(&mut doc, &context).map_err(|refusal| {
        json!({
            "ok": false,
            "code": refusal.code.as_str(),
            "message": refusal.message,
        })
        .to_string()
    })?;
    serde_json::to_string(&doc)
        .map_err(|error| format!("the part document cannot be serialised: {error}"))
}

/// The default plane a fresh construction plane carries.
pub(crate) fn default_plane_definition() -> Value {
    json!({ "mode": "offset", "plane": "@builtin_plane_front" })
}

/// The features array as a mutable list, when the document already has one.
/// A read or a removal must not create the key the document did not carry.
pub(crate) fn existing_features_mut(doc: &mut Value) -> Option<&mut Vec<Value>> {
    doc.get_mut("features")?.as_array_mut()
}

/// The features array as a mutable list, creating it on first write.
pub(crate) fn features_mut(doc: &mut Value) -> Option<&mut Vec<Value>> {
    let root = doc.as_object_mut()?;
    let entry = root
        .entry("features")
        .or_insert_with(|| Value::Array(Vec::new()));
    entry.as_array_mut()
}

/// The features array, when the document carries one.
pub(crate) fn features_of(doc: &Value) -> Option<&Vec<Value>> {
    doc.get("features").and_then(Value::as_array)
}

/// One feature's id, read the way the TypeScript `findFeature` reads it.
pub(crate) fn feature_id(feature: &Value) -> Option<&str> {
    feature.get("id").and_then(Value::as_str)
}

pub(crate) fn feature_kind(feature: &Value) -> Option<&str> {
    feature.get("kind").and_then(Value::as_str)
}

pub(crate) fn feature_label(feature: &Value) -> Option<&str> {
    feature.get("label").and_then(Value::as_str)
}

/// A key whose empty string means "absent" in the TypeScript appliers.
pub(crate) fn non_empty(value: Option<&str>) -> Option<String> {
    value.filter(|text| !text.is_empty()).map(str::to_string)
}

/// The document's stored number grid: `helpers.ts` `round`/`storedNumber`.
/// JavaScript's `Math.round` rounds a half towards +Infinity, so the Rust
/// `f64::round` (away from zero) is not the same function here.
pub(crate) fn round_stored(value: f64) -> f64 {
    let rounded = js_round(value * 1e6) / 1e6;
    if !rounded.is_finite() {
        return value;
    }
    if rounded == 0.0 {
        0.0
    } else {
        rounded
    }
}

pub(crate) fn js_round(value: f64) -> f64 {
    (value + 0.5).floor()
}

/// The stored spelling of one authored number, or None for a non-finite input.
pub(crate) fn stored_number(value: f64) -> Option<f64> {
    value.is_finite().then(|| round_stored(value))
}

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
//! carry partial feature records. `PartDoc` stays the schema and the load gate;
//! the reducers write only the keys the mutation names and leave every other
//! row byte-identical.

pub mod admin;
pub mod names;
pub mod style;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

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
}

impl PartMutation {
    /// The undo-tooltip label, the TypeScript `describeMutation` wording.
    pub fn label(&self) -> String {
        match self {
            Self::RenamePart { .. } => "rename part".to_string(),
            Self::SetPartColor { .. } => "set part colour".to_string(),
            Self::SetPartTransparency { .. } => "set part transparency".to_string(),
            Self::SetPartMetalness { .. } => "set part metalness".to_string(),
            Self::SetPartRoughness { .. } => "set part roughness".to_string(),
            Self::SetPartTransmission { .. } => "set part transmission".to_string(),
            Self::SetBodyVisibility { visible, .. } => {
                if *visible { "show part" } else { "hide part" }.to_string()
            }
            Self::SetFeaturePlane { .. } => "set sketch plane".to_string(),
            Self::AddSketch { .. } => "add sketch".to_string(),
            Self::DeleteFeature { .. } => "delete feature".to_string(),
            Self::SetFeatureVisibility { visible, .. } => if *visible {
                "show feature"
            } else {
                "hide feature"
            }
            .to_string(),
            Self::AddPlane { .. } => "add plane".to_string(),
            Self::SetPlaneDefinitionField { .. } => "set plane field".to_string(),
            Self::RenameFeature { .. } => "rename feature".to_string(),
            Self::ToggleSketchPlaneVisibility => "toggle sketch planes".to_string(),
            Self::TogglePlaneVisibility => "toggle planes".to_string(),
            Self::ReorderFeatures { .. } => "reorder features".to_string(),
            Self::ReorderPickField { .. } => "reorder pick list".to_string(),
            Self::ClearPickField { .. } => "clear pick list".to_string(),
            Self::SetFeatureSuppression { suppressed, .. } => if *suppressed {
                "suppress feature"
            } else {
                "unsuppress feature"
            }
            .to_string(),
            Self::SetLengthUnit { .. } => "set length unit".to_string(),
        }
    }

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

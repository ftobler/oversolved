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
pub mod assembly;
pub mod defs;
mod labels;
pub mod names;
pub mod sketch;
pub mod style;
mod view;

pub use assembly::{AddPartInput, AssemblyMutation, MatePatch};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use doc_core::ids::{IdSource, DRIVE_ID_SEED};
use doc_core::refusal::Refusal;

use crate::kinds::{DeriveOperation, InstanceOrientation, LengthUnit};
use crate::shared::NumberOrExpr;

pub use admin::PICK_FIELD_NAMES;

/// The refusal for an edge-flange K-factor: Convert owns the sheet body's one
/// K, so a script that still sets `k` on a flange is taught where it belongs.
pub(crate) const EDGE_FLANGE_K_HINT: &str =
    "K-factor is set on Convert (sheet_metal_start), not on an edge flange";

/// The constraint kind words refusals name rows with, as `{ kind: word }`.
/// A vitest pins it to the TypeScript constraint registry's labels.
pub fn constraint_kind_words_json() -> String {
    const KINDS: [&str; 22] = [
        "horizontal",
        "vertical",
        "coincident",
        "concentric",
        "equal_length",
        "parallel",
        "normal",
        "tangent",
        "midpoint",
        "fixed",
        "group",
        "colinear",
        "projection",
        "length",
        "radius",
        "diameter",
        "point_distance",
        "point_distance_x",
        "point_distance_y",
        "line_distance",
        "angle",
        "radius_difference",
    ];
    let words: Map<String, Value> = KINDS
        .iter()
        .filter_map(|kind| {
            Some((
                (*kind).to_string(),
                Value::from(names::constraint_kind_word(kind)?),
            ))
        })
        .collect();
    Value::Object(words).to_string()
}

/// The constraint registry facts the add-time shape rules read, as
/// `{ kind: { label, operands, groups } }`. A vitest pins it to the TypeScript
/// registry.
pub fn constraint_registry_json() -> String {
    sketch::registry::constraint_registry_json()
}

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

/// A finish payload that keeps the raw JSON so a bad kind or axis reaches the
/// reducer as a named refusal instead of failing the whole mutation envelope.
#[derive(Clone, Debug, PartialEq)]
pub struct FinishPayload(pub Value);

impl Serialize for FinishPayload {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for FinishPayload {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Value::deserialize(deserializer).map(Self)
    }
}

#[cfg(test)]
impl schemars::JsonSchema for FinishPayload {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "FinishPayload".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "part_core::mutations::FinishPayload".into()
    }

    fn json_schema(generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
        generator.subschema_for::<crate::doc::PartFinish>()
    }
}

/// An authored number whose non-finite value still changes what the reducer
/// does (an `add_constraint` value: a NaN radius is refused, a NaN length is
/// stored without its value). JSON has no NaN, so the host spells a non-finite
/// number as the string `NaN`, `Infinity` or `-Infinity`; a null reads as NaN.
/// The schema says number: no author writes the string form.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AuthoredNumber(pub f64);

impl Serialize for AuthoredNumber {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.0.is_finite() {
            serializer.serialize_f64(self.0)
        } else if self.0.is_nan() {
            serializer.serialize_str("NaN")
        } else if self.0 > 0.0 {
            serializer.serialize_str("Infinity")
        } else {
            serializer.serialize_str("-Infinity")
        }
    }
}

impl<'de> Deserialize<'de> for AuthoredNumber {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match Value::deserialize(deserializer)? {
            Value::Number(n) => Ok(Self(n.as_f64().unwrap_or(f64::NAN))),
            Value::Null => Ok(Self(f64::NAN)),
            Value::String(text) => match text.as_str() {
                "NaN" => Ok(Self(f64::NAN)),
                "Infinity" => Ok(Self(f64::INFINITY)),
                "-Infinity" => Ok(Self(f64::NEG_INFINITY)),
                _ => Err(serde::de::Error::custom("expected a number")),
            },
            _ => Err(serde::de::Error::custom("expected a number")),
        }
    }
}

#[cfg(test)]
impl schemars::JsonSchema for AuthoredNumber {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "AuthoredNumber".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "part_core::mutations::AuthoredNumber".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({ "type": "number" })
    }
}

/// A sketch dimension's authored value: the number the user typed, or the
/// expression text as typed. The loader's own evaluator judges a constant
/// expression for the write-time size rules; a variable name stays unresolved
/// here and the solve owns it. A non-finite number keeps the `AuthoredNumber`
/// spelling so the add rules still tell a NaN radius from a NaN length.
#[derive(Clone, Debug, PartialEq)]
pub enum ConstraintValue {
    Number(f64),
    Expr(String),
}

impl ConstraintValue {
    fn is_expression(&self) -> bool {
        matches!(self, Self::Expr(_))
    }

    fn as_number(&self) -> Option<f64> {
        match self {
            Self::Number(value) => Some(*value),
            Self::Expr(_) => None,
        }
    }

    /// The stored JSON spelling: a finite number on the document grid, or the
    /// trimmed expression text. A literal-number string (`"42"`, `"+5"`, `".5"`,
    /// `"1e3"`) stores as its number, the same spelling the editor writes.
    /// None when the value can never be stored (a non-finite number or an empty
    /// expression).
    fn stored_json(&self) -> Option<Value> {
        match self {
            Self::Number(value) if value.is_finite() => {
                Some(crate::mutations::defs::num(round_stored(*value)))
            }
            Self::Number(_) => None,
            Self::Expr(text) => {
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    return None;
                }
                if let Ok(number) = trimmed.parse::<f64>() {
                    if number.is_finite() {
                        return Some(crate::mutations::defs::num(round_stored(number)));
                    }
                }
                Some(Value::from(trimmed.to_string()))
            }
        }
    }

    /// What the load evaluator can make of the value. A number passes through,
    /// including a non-finite one; a constant expression resolves, and a
    /// variable name or an unsupported construct answers None for the solve.
    fn evaluated(&self) -> Option<f64> {
        match self {
            Self::Number(value) => Some(*value),
            Self::Expr(text) => {
                let value = crate::load::eval::eval_expr(text);
                value.is_finite().then_some(value)
            }
        }
    }
}

impl Serialize for ConstraintValue {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Number(value) => AuthoredNumber(*value).serialize(serializer),
            Self::Expr(text) => serializer.serialize_str(text),
        }
    }
}

impl<'de> Deserialize<'de> for ConstraintValue {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match Value::deserialize(deserializer)? {
            Value::Number(number) => Ok(Self::Number(number.as_f64().unwrap_or(f64::NAN))),
            Value::Null => Ok(Self::Number(f64::NAN)),
            Value::String(text) => match text.as_str() {
                "NaN" => Ok(Self::Number(f64::NAN)),
                "Infinity" => Ok(Self::Number(f64::INFINITY)),
                "-Infinity" => Ok(Self::Number(f64::NEG_INFINITY)),
                _ => Ok(Self::Expr(text)),
            },
            _ => Err(serde::de::Error::custom(
                "expected a number or an expression string",
            )),
        }
    }
}

#[cfg(test)]
impl schemars::JsonSchema for ConstraintValue {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "ConstraintValue".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "part_core::mutations::ConstraintValue".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({ "type": ["number", "string"] })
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
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct PartContext {
    pub consumed_sketch_ids: Vec<String>,
    pub visible_feature_ids: Vec<String>,
    /// The `?` constraint targets the host's query parser classifies as a
    /// projectable B-rep edge or vertex (`classifyBrepOperand`). The parser
    /// stays in TypeScript, so `add_constraint` reads its answer here.
    pub brep_operands: Vec<String>,
    /// The feature the open editor owns, or None outside an edit. The rollback
    /// mirror is the one document write that reads it.
    pub editing_feature_id: Option<String>,
    /// The store's parked rollback position, mirrored into the document when no
    /// editor is open. Absent is end-of-stack.
    pub rollback_position: Option<f64>,
}

impl PartContext {
    pub fn has_consumed(&self, id: &str) -> bool {
        self.consumed_sketch_ids.iter().any(|held| held == id)
    }

    pub fn has_visible(&self, id: &str) -> bool {
        self.visible_feature_ids.iter().any(|held| held == id)
    }
}

/// One feature's cleanup plan: the projection constraint ids and the
/// superfluous constraint ids the last solve flagged. Both lists are matched by
/// id inside that sketch.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DanglingContent {
    pub projections: Vec<String>,
    pub constraints: Vec<String>,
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
    /// Set a part surface finish; null means smooth.
    SetPartFinish {
        body_id: String,
        finish: FinishPayload,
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
    /// Show or hide a sketch, helix, plane or origin; a body uses `set_body_visibility`.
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
    /// Set one viewer option stored in the document.
    SetViewOption {
        key: String,
        value: serde_json::Value,
    },
    /// Park the feature-tree rollback bar; the position is advisory because the
    /// session's mirror owns the document write.
    SetRollback { position: NullableNumber },
    /// Remove the projections and superfluous constraints a solve flagged as
    /// dangling, per the cleanup plan the caller derived from its last solve.
    RemoveDanglingContent {
        features: std::collections::BTreeMap<String, DanglingContent>,
    },
    /// The undo-only marker that collapses an edit session into one entry.
    EditSession {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        description: Option<String>,
    },
    /// A label carrier: its entry's document is what matters, the payload names
    /// the change the label was composed from.
    PreviewCommit { description: String },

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
    /// Add one part to a boolean's tools list.
    AddBooleanTool { feature_id: String, tool: String },
    /// Remove one part from a boolean's tools list.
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
    /// Add a derive part: copies another workspace part's live solids into this part.
    #[serde(rename_all = "snake_case")]
    AddDerivePart {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        source: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        targets: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        orientation: Option<InstanceOrientation>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rotation: Option<NumberOrExpr>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        flip: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        operation: Option<DeriveOperation>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_body: Option<String>,
    },
    /// Set one derive part field, e.g. targets, orientation or operation.
    SetDerivePartField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
    /// Add a target pick to a derive part.
    AddDerivePartTarget {
        feature_id: String,
        target_query: String,
    },
    /// Remove a derive part target by index.
    RemoveDerivePartTarget { feature_id: String, index: Lenient },
    /// Relink a derive part to another source part document.
    SetDeriveSource { feature_id: String, source: String },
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
    /// Add one location ref to a hole (toggles an already-listed ref out).
    AddHoleLocation {
        feature_id: String,
        location_query: String,
    },
    /// Remove a hole location by index.
    RemoveHoleLocation { feature_id: String, index: Lenient },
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
    /// Add a split feature, optionally with its parts, plane and kept side (defaults to both).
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
    /// Add an edge flange to a tracked sheet: outline edges or sketch lines
    /// lying on them, length, angle and direction.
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
        start_offset: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        end_offset: Given,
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
    /// Bend a tracked sheet panel along a straight sketch line crossing it.
    #[serde(rename_all = "snake_case")]
    AddSheetBend {
        #[serde(rename = "featureId")]
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, rename = "insertAt", skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        line: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        angle: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        direction: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        radius: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        fixed_side: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        line_position: Given,
    },
    /// Set one bend field, e.g. angle, direction, radius or fixed_side.
    SetSheetBendField {
        feature_id: String,
        field: String,
        value: Lenient,
    },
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
    /// End a tracked sheet, keeping a bent or flat B-rep as an ordinary part.
    AddSheetMetalEnd {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        insert_at: Option<f64>,
        #[serde(default, skip_serializing_if = "Given::absent")]
        start: Given,
        #[serde(default, skip_serializing_if = "Given::absent")]
        result: Given,
    },
    /// Set one End field, e.g. result.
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
    // ─── sketch ───
    /// Flip the construction flag on whole entities and face-projection wires.
    ToggleConstruction { targets: Vec<String> },
    /// Move a dimension label to a stored position.
    SetConstraintPos {
        feature_id: String,
        constraint_id: String,
        pos: [f64; 2],
    },
    /// Flip a signed dimension: sets +1 or -1; any negative value is -1, anything else +1.
    SetConstraintSign {
        feature_id: String,
        constraint_id: String,
        sign: f64,
    },
    /// Set a dimension's value.
    SetConstraintValue {
        feature_id: String,
        constraint_id: String,
        value: ConstraintValue,
        /// The optional sketch-local centre a first length dimension scales an
        /// otherwise unreferenced sketch about; every other write (including a
        /// unit-suffixed constant) is plain.
        #[serde(
            default,
            rename = "rescale_about",
            skip_serializing_if = "Option::is_none"
        )]
        rescale_about: Option<[f64; 2]>,
    },
    /// Flip a dimension between a driver and a reference measurement.
    SetConstraintDriven {
        feature_id: String,
        constraint_id: String,
        driven: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<f64>,
    },
    /// Set or clear one dimension's expression name.
    SetConstraintName {
        feature_id: String,
        constraint_id: String,
        // Required: null is the "clear the name" spelling, never an absent key.
        #[serde(deserialize_with = "Option::deserialize")]
        #[cfg_attr(test, schemars(required))]
        name: Option<String>,
    },
    /// Drop one sketch point onto a position.
    MoveVertex {
        feature_id: String,
        entity_id: String,
        vertex_key: String,
        to: [f64; 2],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        solved_geometry: Option<Value>,
    },
    /// Translate one whole entity by a delta.
    MoveEntity {
        feature_id: String,
        entity_id: String,
        delta: [f64; 2],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        solved_geometry: Option<Value>,
    },
    /// Translate a dragged selection in one step.
    MoveSketchGroup {
        feature_id: String,
        members: Vec<sketch::DragMember>,
        delta: [f64; 2],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        solved_geometry: Option<Value>,
    },
    /// Change a pinned circle's radius from a rim drag.
    ResizeCircle {
        feature_id: String,
        entity_id: String,
        radius: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        solved_geometry: Option<Value>,
    },
    // A fit spline's params are its fit points, with optional authored end
    // tangents the reducer turns into handles.
    /// Add one sketch entity of a kind with numeric params.
    AddEntity {
        feature_id: String,
        kind: String,
        params: Vec<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entity_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dimensions: Option<bool>,
        /// Create the entity as construction geometry.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        construction: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tangents: Option<[Option<[f64; 2]>; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tangent_scale: Option<bool>,
    },
    /// Insert one fit point into a fit spline at a positional index.
    InsertFitPoint {
        feature_id: String,
        entity_id: String,
        index: f64,
        point: [f64; 2],
    },
    // `materialize` carries a deleted face projection's solved member rows,
    // frozen in place.
    /// Delete sketch entities, vertices or constraints by `targets` refs (entity:/vertex:/constraint: <sketchId>:...), not featureId + ids.
    Delete {
        targets: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        materialize: Option<Vec<sketch::delete::MaterializedMember>>,
    },
    // A face source records one live constraint with derived member ids; any
    // other source adds one held entity. The dispatch resolves a selector
    // `source` and fills the face's `constraintId` and `members` first.
    /// Project a part edge, face or another sketch's geometry into a sketch as a live projection constraint.
    AddProjectedEntity {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        source: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entity_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        constraint_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        members: Option<std::collections::BTreeMap<String, String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        excluded: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        construction: Option<bool>,
    },
    // A face projection carries its solved member rows in `materialize`.
    /// Convert a projected entity or projection constraint to ordinary geometry, fixed by default.
    FreezeProjection {
        feature_id: String,
        target: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<sketch::freeze::FreezeMode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        materialize: Option<Vec<sketch::delete::MaterializedMember>>,
    },
    /// Set or remove one end handle of a fit spline.
    SetFitSplineHandle {
        feature_id: String,
        entity_id: String,
        end: FitSplineEnd,
        // Required: null is the "remove the handle" spelling, never an absent key.
        // TypeScript read a missing key as a removal that kept the c1/c2
        // constraints, dangling; serde refuses that payload instead.
        #[serde(deserialize_with = "Option::deserialize")]
        #[cfg_attr(test, schemars(required))]
        handle: Option<[f64; 2]>,
    },
    // ─── sketch: constraint authoring ───
    // The reducer reports `{ outcome, warnings }`: `added`, `duplicate` or
    // `refused`, and the dev-console lines the TypeScript applier printed.
    /// Add a sketch constraint over entity refs.
    AddConstraint {
        feature_id: String,
        kind: String,
        targets: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<ConstraintValue>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pos: Option<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sign: Option<f64>,
        /// A diameter drawn as a linear dimension along this sketch axis,
        /// spelled as the stored row spells it.
        #[serde(
            default,
            rename = "linear_axis",
            skip_serializing_if = "Option::is_none"
        )]
        linear_axis: Option<crate::doc::sketch_data::LinearAxis>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        driven: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hold: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
    /// Add a sketch entity and pin one of its vertices to a snap target.
    AddEntityWithConstraint {
        feature_id: String,
        kind: String,
        params: Vec<f64>,
        vertex_key: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snap_vertex_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snap_entity_ref: Option<String>,
        constraint_kind: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entity_id: Option<String>,
        /// Create the entity as construction geometry.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        construction: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tangents: Option<[Option<[f64; 2]>; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tangent_scale: Option<bool>,
    },
    // The drop is written first, then the snap constraint, in one apply so a
    // snapped release is one undo step; reports `{ warnings }`.
    /// Drag a sketch vertex and pin it to a snap target (gesture plumbing).
    MoveVertexWithConstraint {
        feature_id: String,
        entity_id: String,
        vertex_key: String,
        to: [f64; 2],
        constraint_kind: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snap_vertex_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snap_entity_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        solved_geometry: Option<Value>,
    },
    // ─── sketch copies and imports ───
    /// Mirror sketch entities about a line of the same sketch, adding the mirrored copies as authored geometry.
    MirrorEntities {
        feature_id: String,
        source_ids: Vec<String>,
        line: String,
    },
    // The numeric fields stay loose (`count: 2.5`, an unknown `mode`) because
    // the TypeScript planner is the one that refuses them by name.
    /// Repeat sketch entities as authored copies: linear, grid, rotate, or one transformed copy (optionally into another sketch on the same plane).
    PatternEntities {
        feature_id: String,
        source_ids: Vec<String>,
        mode: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        count: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        count2: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pitch: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pitch2: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        direction: Option<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        direction2: Option<[f64; 2]>,
        #[serde(rename = "angle_deg", default, skip_serializing_if = "Option::is_none")]
        angle_deg: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        center: Option<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        translate: Option<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_feature_id: Option<String>,
    },
    // The clip is the one `validateClip` returned in the applier adapter.
    /// Paste a clipboard clip of sketch entities, with the constraints that stay inside it, as authored geometry.
    PasteSketchEntities {
        feature_id: String,
        clip: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        offset: Option<[f64; 2]>,
    },
    // `content`, `file` and `layers` are the public payload the TypeScript
    // adapter consumes: it parses the file and sends the parsed rows in the
    // internal `entities` field, kept out of the catalog schema.
    /// Import the entities of an ASCII DXF profile into a sketch.
    ImportDxf {
        feature_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        content: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        file: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        layers: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, schemars(skip))]
        entities: Option<Vec<sketch::import::SketchRow>>,
    },
    // The adapter expands the string and sends the outline rows in the internal
    // `rows` field, kept out of the catalog schema; the placement fields are
    // what it expanded from.
    /// Write a string into a sketch as authored glyph outlines (lines and cubic splines).
    AddText {
        feature_id: String,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        origin: Option<[f64; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        angle: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        align: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, schemars(skip))]
        rows: Option<Vec<sketch::import::SketchRow>>,
    },
    // ─── sketch: piece rewrites ───
    // The vertex keys and `end` stay loose strings: the planner refuses a bad
    // one by name, as the TypeScript one did, instead of a parse error.
    /// Round one or more sketch corners by trimming both straight sides and adding a tangent arc.
    FilletCorners {
        feature_id: String,
        radius: f64,
        corners: Vec<sketch::fillet_geometry::FilletCornerPick>,
    },
    /// Split one sketch curve at one or more points into entities meeting there; the shape does not change.
    SplitEntity {
        feature_id: String,
        entity_id: String,
        at: Vec<[f64; 2]>,
    },
    // The cuts are solve facts the trim tool or the drive's sugar stored at
    // pick time; null is the entity's own end.
    /// Remove the piece of one sketch curve between the two nearest cuts (or the whole curve when nothing cuts it).
    TrimEntity {
        feature_id: String,
        entity_id: String,
        #[serde(deserialize_with = "Option::deserialize")]
        #[cfg_attr(test, schemars(required))]
        from: Option<sketch::trim::TrimCut>,
        #[serde(deserialize_with = "Option::deserialize")]
        #[cfg_attr(test, schemars(required))]
        to: Option<sketch::trim::TrimCut>,
    },
    // `to` and `by` are the solve's boundary, stored at pick time.
    /// Grow one open end of a line or an arc along its own carrier to the first boundary, and tie it there.
    ExtendEntity {
        feature_id: String,
        entity_id: String,
        end: String,
        to: [f64; 2],
        by: String,
    },
    // ─── sketch: sugar ───
    // Each reports `{ warnings }`, the dev-console lines the TypeScript applier
    // printed; its constraints go through `add_constraint`.
    /// Add an axis-aligned rectangle with its lines and constraints; the created line ids are ordered bottom, right, top, left.
    AddRect {
        feature_id: String,
        p0: [f64; 2],
        p1: [f64; 2],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        p0_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        p1_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dimensions: Option<bool>,
        /// Create every added entity as construction geometry.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        construction: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entity_ids: Option<Vec<String>>,
    },
    /// Add a rectangle by centre and corner.
    AddCenterRect {
        feature_id: String,
        center: [f64; 2],
        corner: [f64; 2],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        center_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        corner_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dimensions: Option<bool>,
        /// Create every added entity as construction geometry.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        construction: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entity_ids: Option<Vec<String>>,
    },
    /// Add a regular polygon by centre, corner and side count.
    AddNgon {
        feature_id: String,
        center: [f64; 2],
        corner: [f64; 2],
        sides: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        center_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        corner_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dimensions: Option<bool>,
        /// Create every added entity as construction geometry.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        construction: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entity_ids: Option<Vec<String>>,
    },
    /// Add an arc through three points: a start, a point on the arc, and an end.
    AddThreePointArc {
        feature_id: String,
        start: [f64; 2],
        through: [f64; 2],
        end: [f64; 2],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start_ref: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        end_ref: Option<String>,
        /// Create the arc as construction geometry.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        construction: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entity_id: Option<String>,
    },
    // `sideFactors` is internal: the TypeScript adapter runs `offsetSidePlan`
    // (it needs the viewport's even-odd profile probe) and sends each source's
    // seed factor, kept out of the catalog schema. Absent, every factor is 1.
    /// Offset sketch entities by a distance. Each sourceId must name an entity in the featureId sketch; a connected chain (coincident or coordinate-joined) is refitted corner to corner: every rebuilt joint gets a coincident on the two copy vertices, a sharp joint is mitred on the offset curves, and a joint the sources already meet tangentially keeps the coincident plus a `tangent`.
    ApplyOffset {
        feature_id: String,
        source_ids: Vec<String>,
        distance: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, schemars(skip))]
        side_factors: Option<std::collections::BTreeMap<String, f64>>,
    },
}

/// Which end of a fit spline a handle edit names.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum FitSplineEnd {
    Start,
    End,
}

/// The id source a minting reducer draws from: `bytes` random bytes as a
/// base64url id. The browser passes the TypeScript `randomId`, so the seeded
/// drive source and the session's id scope keep working unchanged; a native
/// caller passes a `doc_core::ids::IdSource`.
pub type IdMint<'a> = dyn FnMut(usize) -> String + 'a;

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
            | Self::SetPartFinish { .. }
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
            Self::SetViewOption { .. } => true,
            Self::SetRollback { .. } | Self::RemoveDanglingContent { .. } => true,
            Self::EditSession { .. } | Self::PreviewCommit { .. } => false,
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
            | Self::SetDerivePartField { .. }
            | Self::SetHoleField { .. }
            | Self::SetTransformField { .. }
            | Self::SetMirrorField { .. }
            | Self::SetSplitField { .. }
            | Self::SetVariableField { .. }
            | Self::SetHelixField { .. }
            | Self::SetSheetMetalStartField { .. }
            | Self::SetSheetEdgeFlangeField { .. }
            | Self::SetSheetBendField { .. }
            | Self::SetSheetView { .. }
            | Self::SetSheetMetalEndField { .. }
            | Self::SetConstraintPos { .. }
            | Self::SetConstraintSign { .. }
            | Self::SetConstraintValue { .. }
            | Self::SetConstraintDriven { .. }
            | Self::SetConstraintName { .. }
            | Self::RemoveExtrudeProfile { .. }
            | Self::RemoveRevolveProfile { .. }
            | Self::RemoveHoleLocation { .. }
            | Self::RemoveSweepProfile { .. }
            | Self::RemoveSweepPath { .. }
            | Self::RemoveCurvePatternPath { .. }
            | Self::RemoveInstancePatternTarget { .. }
            | Self::RemoveDerivePartTarget { .. }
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
            | Self::AddHoleLocation { .. }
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
            | Self::AddDerivePart { .. }
            | Self::AddDerivePartTarget { .. }
            | Self::SetDeriveSource { .. }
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
            | Self::AddSheetBend { .. }
            | Self::AddSheetMetalStart { .. }
            | Self::AddSheetMetalEnd { .. }
            | Self::AddVariable { .. }
            | Self::AddHelix { .. }
            | Self::ToggleConstruction { .. }
            | Self::MoveVertex { .. }
            | Self::MoveEntity { .. }
            | Self::MoveSketchGroup { .. }
            | Self::ResizeCircle { .. }
            | Self::AddEntity { .. }
            | Self::InsertFitPoint { .. }
            | Self::Delete { .. }
            | Self::AddProjectedEntity { .. }
            // Freezing removes a projection and appends a fixed row (or the
            // materialized member rows): a repeat is a change or a refusal.
            | Self::FreezeProjection { .. } => false,
            Self::SetFitSplineHandle { .. } => true,
            // A resolved add appends a fresh unique id; a snapped add also
            // writes its entity, and a snapped drop also moves its vertex.
            Self::AddConstraint { .. }
            | Self::AddEntityWithConstraint { .. }
            | Self::MoveVertexWithConstraint { .. } => false,
            // ─── sketch copies and imports ───
            // A refused DXF file leaves the sketch byte-identical.
            Self::ImportDxf { .. } => true,
            // Each mints a fresh block of copies or outlines every dispatch.
            Self::MirrorEntities { .. }
            | Self::PatternEntities { .. }
            | Self::PasteSketchEntities { .. }
            | Self::AddText { .. } => false,
            // ─── sketch: sugar ───
            // Each appends fresh entities every dispatch.
            Self::AddRect { .. }
            | Self::AddCenterRect { .. }
            | Self::AddNgon { .. }
            | Self::AddThreePointArc { .. }
            | Self::ApplyOffset { .. } => false,
            // ─── sketch: piece rewrites ───
            // Each mints new piece or arc ids, or moves an end that a repeat
            // would move again.
            Self::FilletCorners { .. }
            | Self::SplitEntity { .. }
            | Self::TrimEntity { .. }
            | Self::ExtendEntity { .. } => false,
        }
    }

    /// The undo tooltip's label, the TypeScript `describeMutation` port.
    pub fn label(&self) -> String {
        labels::describe(&self.payload())
    }

    /// The payload as the JSON bag the feature-definition reducers read: the
    /// caller's keys, with an explicit null kept apart from an absent key.
    pub(crate) fn payload(&self) -> Map<String, Value> {
        match serde_json::to_value(self) {
            Ok(Value::Object(map)) => map,
            _ => Map::new(),
        }
    }

    /// Apply the change to the document with a seeded id source, for native
    /// callers that do not share the browser's minted-id sequence.
    pub fn apply(&self, doc: &mut Value, ctx: &PartContext) -> Result<(), Refusal> {
        let mut source = IdSource::new(DRIVE_ID_SEED);
        self.apply_with_ids(doc, ctx, &mut |bytes| source.mint(bytes))
            .map(|_| ())
    }

    /// Apply the change, drawing every new id from `mint`. The answer is the
    /// reducer's report for the host: the minted entity id of an add, or null
    /// when the reducer has nothing to report. A refusal leaves `doc`
    /// untouched, because the caller hands the reducer a clone it discards on
    /// error.
    pub fn apply_with_ids(
        &self,
        doc: &mut Value,
        ctx: &PartContext,
        mint: &mut IdMint,
    ) -> Result<Value, Refusal> {
        match self {
            Self::AddEntity {
                feature_id,
                kind,
                params,
                entity_id,
                dimensions,
                construction,
                tangents,
                tangent_scale,
            } => {
                let construction = *construction == Some(true);
                if kind == "fit_spline" {
                    let added = sketch::fit_spline::add_fit_spline(
                        doc,
                        feature_id,
                        params,
                        entity_id.as_deref(),
                        construction,
                        *tangents,
                        *tangent_scale,
                        mint,
                    );
                    return Ok(added.map_or(Value::Null, Value::from));
                }
                let Some(eid) = sketch::add_entity(
                    doc,
                    feature_id,
                    kind,
                    params,
                    entity_id.as_deref(),
                    construction,
                    mint,
                ) else {
                    return Ok(Value::Null);
                };
                // The size is the one DOF a single entity author can close
                // here. The dimension can still be refused: a radius just over
                // the size floor rounds onto it. Its warnings ride beside the
                // id so the host prints them, as the TypeScript applier did.
                if *dimensions == Some(true) {
                    let mut warnings = Vec::new();
                    let mut env = sketch::add_constraint::AddEnv {
                        brep_operands: &ctx.brep_operands,
                        mint,
                        warnings: &mut warnings,
                    };
                    sketch::add_constraint::add_entity_dimension(
                        doc, feature_id, kind, &eid, &mut env,
                    )?;
                    return Ok(json!({ "entityId": eid, "warnings": warnings }));
                }
                Ok(Value::from(eid))
            }
            Self::AddConstraint {
                feature_id,
                kind,
                targets,
                value,
                pos,
                sign,
                linear_axis,
                id,
                driven,
                hold,
                name,
            } => {
                let mut warnings = Vec::new();
                let mut env = sketch::add_constraint::AddEnv {
                    brep_operands: &ctx.brep_operands,
                    mint,
                    warnings: &mut warnings,
                };
                let add = sketch::add_constraint::ConstraintAdd {
                    kind,
                    targets: targets.clone(),
                    value: value.clone(),
                    pos: *pos,
                    sign: *sign,
                    linear_axis: *linear_axis,
                    id: id.as_deref(),
                    driven: *driven == Some(true),
                    hold: *hold == Some(true),
                    name: name.as_deref(),
                };
                let outcome =
                    sketch::add_constraint::add_constraint(doc, feature_id, add, &mut env)?;
                Ok(json!({ "outcome": outcome.word(), "warnings": warnings }))
            }
            Self::AddEntityWithConstraint {
                feature_id,
                kind,
                params,
                vertex_key,
                snap_vertex_id,
                snap_entity_ref,
                constraint_kind,
                entity_id,
                construction,
                tangents,
                tangent_scale,
            } => {
                let mut warnings = Vec::new();
                let mut env = sketch::add_constraint::AddEnv {
                    brep_operands: &ctx.brep_operands,
                    mint,
                    warnings: &mut warnings,
                };
                let add = sketch::add_constraint::EntityWithConstraint {
                    kind,
                    params,
                    vertex_key,
                    snap_vertex_id: snap_vertex_id.as_deref(),
                    snap_entity_ref: snap_entity_ref.as_deref(),
                    constraint_kind,
                    entity_id: entity_id.as_deref(),
                    construction: *construction == Some(true),
                    tangents: *tangents,
                    tangent_scale: *tangent_scale,
                };
                sketch::add_constraint::add_entity_with_constraint(
                    doc, feature_id, &add, &mut env,
                )?;
                Ok(json!({ "warnings": warnings }))
            }
            Self::MoveVertexWithConstraint {
                feature_id,
                entity_id,
                vertex_key,
                to,
                constraint_kind,
                snap_vertex_id,
                snap_entity_ref,
                solved_geometry,
            } => {
                sketch::move_vertex(
                    doc,
                    feature_id,
                    entity_id,
                    vertex_key,
                    *to,
                    solved_geometry.as_ref().and_then(Value::as_object),
                );
                let mut warnings = Vec::new();
                let mut env = sketch::add_constraint::AddEnv {
                    brep_operands: &ctx.brep_operands,
                    mint,
                    warnings: &mut warnings,
                };
                let snap = sketch::add_constraint::VertexSnap {
                    entity_id,
                    vertex_key,
                    snap_vertex_id: snap_vertex_id.as_deref(),
                    snap_entity_ref: snap_entity_ref.as_deref(),
                    constraint_kind,
                };
                sketch::add_constraint::add_vertex_snap(doc, feature_id, &snap, &mut env)?;
                Ok(json!({ "warnings": warnings }))
            }
            Self::FreezeProjection {
                feature_id,
                target,
                mode,
                materialize,
            } => sketch::freeze::freeze_projection(
                doc,
                feature_id,
                target,
                mode.unwrap_or_default(),
                materialize.as_deref(),
                mint,
            )
            .map(|()| Value::Null),
            Self::AddProjectedEntity {
                feature_id,
                kind,
                source,
                entity_id,
                constraint_id,
                members,
                excluded,
                construction,
            } => Ok(sketch::projection::add_projected_entity(
                doc,
                feature_id,
                kind.as_deref().unwrap_or_default(),
                source,
                &sketch::projection::ProjectionAdd {
                    entity_id: entity_id.as_deref(),
                    constraint_id: constraint_id.as_deref(),
                    members: members.as_ref(),
                    excluded: excluded.as_deref(),
                    construction: *construction,
                },
                mint,
            )),
            // ─── sketch copies and imports ───
            Self::MirrorEntities {
                feature_id,
                source_ids,
                line,
            } => {
                sketch::mirror::mirror_entities(doc, feature_id, source_ids, line, mint);
                Ok(Value::Null)
            }
            Self::PatternEntities {
                feature_id,
                source_ids,
                mode,
                count,
                count2,
                pitch,
                pitch2,
                direction,
                direction2,
                angle_deg,
                center,
                translate,
                target_feature_id,
            } => {
                let step = sketch::pattern::PatternStep {
                    feature_id,
                    source_ids,
                    target_feature_id: target_feature_id.as_deref(),
                    fields: sketch::copy_math::PatternFields {
                        mode,
                        count: *count,
                        count2: *count2,
                        pitch: *pitch,
                        pitch2: *pitch2,
                        direction: *direction,
                        direction2: *direction2,
                        angle_deg: *angle_deg,
                        center: *center,
                        translate: *translate,
                    },
                };
                sketch::pattern::pattern_entities(doc, &step, mint);
                Ok(Value::Null)
            }
            Self::PasteSketchEntities {
                feature_id,
                clip,
                offset,
            } => sketch::paste::paste_sketch_entities(doc, feature_id, clip, *offset, mint)
                .map(|()| Value::Null),
            Self::ImportDxf {
                feature_id,
                group,
                entities,
                ..
            } => {
                if let Some(rows) = entities {
                    sketch::import::import_dxf(doc, feature_id, rows, *group, mint);
                }
                Ok(Value::Null)
            }
            Self::AddText {
                feature_id, rows, ..
            } => {
                if let Some(rows) = rows {
                    sketch::import::add_text(doc, feature_id, rows, mint);
                }
                Ok(Value::Null)
            }
            // ─── sketch: piece rewrites ───
            // Each answers `{warnings, refused?}`: the dev-console lines the
            // TypeScript reducer printed, and the planner's reason on a refusal
            // that leaves the document untouched.
            Self::FilletCorners {
                feature_id,
                radius,
                corners,
            } => piece_step(ctx, mint, |env| {
                sketch::fillet::fillet_corners(doc, feature_id, *radius, corners, env)
            }),
            Self::SplitEntity {
                feature_id,
                entity_id,
                at,
            } => piece_step(ctx, mint, |env| {
                sketch::split::split_entity(doc, feature_id, entity_id, at, env)
            }),
            Self::TrimEntity {
                feature_id,
                entity_id,
                from,
                to,
            } => piece_step(ctx, mint, |env| {
                sketch::trim::trim_entity(
                    doc,
                    feature_id,
                    entity_id,
                    from.as_ref(),
                    to.as_ref(),
                    env,
                )
            }),
            Self::ExtendEntity {
                feature_id,
                entity_id,
                end,
                to,
                by,
            } => piece_step(ctx, mint, |env| {
                sketch::extend::extend_entity(doc, feature_id, entity_id, end, *to, by, env)
            }),
            // ─── sketch: sugar ───
            Self::AddRect {
                feature_id,
                p0,
                p1,
                p0_ref,
                p1_ref,
                dimensions,
                construction,
                entity_ids,
            } => sugar_report(ctx, mint, |env| {
                let add = sketch::sugar::RectAdd {
                    a: *p0,
                    b: *p1,
                    a_ref: p0_ref.as_deref(),
                    b_ref: p1_ref.as_deref(),
                    entity_ids: entity_ids.as_deref(),
                    dimensions: *dimensions == Some(true),
                    construction: *construction == Some(true),
                };
                sketch::sugar::add_rect(doc, feature_id, &add, env)
            }),
            Self::AddCenterRect {
                feature_id,
                center,
                corner,
                center_ref,
                corner_ref,
                dimensions,
                construction,
                entity_ids,
            } => sugar_report(ctx, mint, |env| {
                let add = sketch::sugar::RectAdd {
                    a: *center,
                    b: *corner,
                    a_ref: center_ref.as_deref(),
                    b_ref: corner_ref.as_deref(),
                    entity_ids: entity_ids.as_deref(),
                    dimensions: *dimensions == Some(true),
                    construction: *construction == Some(true),
                };
                sketch::sugar::add_center_rect(doc, feature_id, &add, env)
            }),
            Self::AddNgon {
                feature_id,
                center,
                corner,
                sides,
                center_ref,
                corner_ref,
                dimensions,
                construction,
                entity_ids,
            } => sugar_report(ctx, mint, |env| {
                let add = sketch::sugar::NgonAdd {
                    center: *center,
                    corner: *corner,
                    sides: *sides,
                    center_ref: center_ref.as_deref(),
                    corner_ref: corner_ref.as_deref(),
                    entity_ids: entity_ids.as_deref(),
                    dimensions: *dimensions == Some(true),
                    construction: *construction == Some(true),
                };
                sketch::sugar::add_ngon(doc, feature_id, &add, env)
            }),
            Self::AddThreePointArc {
                feature_id,
                start,
                through,
                end,
                start_ref,
                end_ref,
                entity_id,
                construction,
            } => sugar_report(ctx, mint, |env| {
                let add = sketch::sugar::ThreePointArcAdd {
                    start: *start,
                    through: *through,
                    end: *end,
                    start_ref: start_ref.as_deref(),
                    end_ref: end_ref.as_deref(),
                    entity_id: entity_id.as_deref(),
                    construction: *construction == Some(true),
                };
                sketch::sugar::add_three_point_arc(doc, feature_id, &add, env)
            }),
            Self::ApplyOffset {
                feature_id,
                source_ids,
                distance,
                side_factors,
            } => sugar_report(ctx, mint, |env| {
                sketch::offset::apply_offset(
                    doc,
                    feature_id,
                    source_ids,
                    *distance,
                    side_factors.as_ref(),
                    env,
                )
            }),
            Self::SetConstraintValue {
                feature_id,
                constraint_id,
                value,
                rescale_about,
            } => {
                let scaled = sketch::set_constraint_value(
                    doc,
                    feature_id,
                    constraint_id,
                    value,
                    *rescale_about,
                )?;
                Ok(scaled.map_or(Value::Null, |factor| json!({ "scaled": factor })))
            }
            _ => self.apply_plain(doc, ctx).map(|()| Value::Null),
        }
    }

    /// The reducers that mint nothing and report nothing.
    fn apply_plain(&self, doc: &mut Value, ctx: &PartContext) -> Result<(), Refusal> {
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
            Self::SetPartFinish { body_id, finish } => {
                style::set_part_finish(doc, body_id, &finish.0)?;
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
            } => admin::set_feature_visibility(doc, feature_id, *visible, ctx),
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
            Self::SetViewOption { key, value } => view::set_view_option(doc, key, value),
            Self::ToggleConstruction { targets } => {
                sketch::toggle_construction(doc, targets);
                Ok(())
            }
            Self::SetConstraintPos {
                feature_id,
                constraint_id,
                pos,
            } => {
                sketch::set_constraint_pos(doc, feature_id, constraint_id, *pos);
                Ok(())
            }
            Self::SetConstraintSign {
                feature_id,
                constraint_id,
                sign,
            } => {
                sketch::set_constraint_sign(doc, feature_id, constraint_id, *sign);
                Ok(())
            }
            Self::SetConstraintDriven {
                feature_id,
                constraint_id,
                driven,
                value,
            } => sketch::set_constraint_driven(doc, feature_id, constraint_id, *driven, *value),
            Self::SetConstraintName {
                feature_id,
                constraint_id,
                name,
            } => sketch::set_constraint_name(doc, feature_id, constraint_id, name.as_deref()),
            Self::MoveVertex {
                feature_id,
                entity_id,
                vertex_key,
                to,
                solved_geometry,
            } => {
                sketch::move_vertex(
                    doc,
                    feature_id,
                    entity_id,
                    vertex_key,
                    *to,
                    solved_geometry.as_ref().and_then(Value::as_object),
                );
                Ok(())
            }
            Self::MoveEntity {
                feature_id,
                entity_id,
                delta,
                solved_geometry,
            } => {
                sketch::move_entity(
                    doc,
                    feature_id,
                    entity_id,
                    *delta,
                    solved_geometry.as_ref().and_then(Value::as_object),
                );
                Ok(())
            }
            Self::MoveSketchGroup {
                feature_id,
                members,
                delta,
                solved_geometry,
            } => sketch::move_sketch_group(
                doc,
                feature_id,
                members,
                *delta,
                solved_geometry.as_ref().and_then(Value::as_object),
            ),
            Self::ResizeCircle {
                feature_id,
                entity_id,
                radius,
                solved_geometry,
            } => {
                sketch::resize_circle(
                    doc,
                    feature_id,
                    entity_id,
                    *radius,
                    solved_geometry.as_ref().and_then(Value::as_object),
                );
                Ok(())
            }
            Self::InsertFitPoint {
                feature_id,
                entity_id,
                index,
                point,
            } => {
                sketch::fit_spline::insert_fit_point(doc, feature_id, entity_id, *index, *point);
                Ok(())
            }
            Self::SetFitSplineHandle {
                feature_id,
                entity_id,
                end,
                handle,
            } => {
                let end = match end {
                    FitSplineEnd::Start => "start",
                    FitSplineEnd::End => "end",
                };
                sketch::fit_spline::set_fit_spline_handle(doc, feature_id, entity_id, end, *handle);
                Ok(())
            }
            Self::Delete {
                targets,
                materialize,
            } => {
                sketch::delete::delete(doc, targets, materialize.as_deref());
                Ok(())
            }
            Self::SetRollback { position } => {
                set_rollback_value(doc, position.0);
                Ok(())
            }
            Self::RemoveDanglingContent { features } => {
                remove_dangling_content(doc, features);
                Ok(())
            }
            // Undo-only carriers: the entry they push is the whole effect.
            Self::EditSession { .. } | Self::PreviewCommit { .. } => Ok(()),
            // Minting reducers are answered by `apply_with_ids` before this.
            Self::AddEntity { .. }
            | Self::FreezeProjection { .. }
            | Self::AddProjectedEntity { .. }
            | Self::AddConstraint { .. }
            | Self::AddEntityWithConstraint { .. }
            | Self::MoveVertexWithConstraint { .. }
            | Self::MirrorEntities { .. }
            | Self::PatternEntities { .. }
            | Self::PasteSketchEntities { .. }
            | Self::ImportDxf { .. }
            | Self::AddText { .. }
            | Self::AddRect { .. }
            | Self::AddCenterRect { .. }
            | Self::AddNgon { .. }
            | Self::AddThreePointArc { .. }
            | Self::ApplyOffset { .. }
            | Self::FilletCorners { .. }
            | Self::SplitEntity { .. }
            | Self::TrimEntity { .. }
            | Self::ExtendEntity { .. } => Ok(()),
            // Every remaining variant is a feature definition; `idempotent()`
            // above is the exhaustive list.
            _ => defs::apply(doc, &self.payload()),
        }
    }
}

/// Run one sugar reducer and wrap its warnings as the host report
/// `{ warnings }`; a capability refusal from an authored constraint stays an
/// error.
fn sugar_report(
    ctx: &PartContext,
    mint: &mut IdMint,
    run: impl FnOnce(&mut sketch::add_constraint::AddEnv) -> Result<(), Refusal>,
) -> Result<Value, Refusal> {
    let mut warnings = Vec::new();
    let mut env = sketch::add_constraint::AddEnv {
        brep_operands: &ctx.brep_operands,
        mint,
        warnings: &mut warnings,
    };
    run(&mut env)?;
    Ok(json!({ "warnings": warnings }))
}

/// Parse one mutation payload, for the idempotence query the TypeScript guard
/// still needs while the family tables shrink. An edge flange that still sets
/// `k` is refused by name before serde sees the field, so the caller learns
/// Convert owns the K-factor instead of a generic unknown-field sentence.
pub fn parse_mutation(json: &str) -> Result<PartMutation, String> {
    let value: Value = serde_json::from_str(json)
        .map_err(|error| format!("the mutation cannot be read: {error}"))?;
    if edge_flange_sets_k(&value) {
        return Err(format!("the mutation cannot be read: {EDGE_FLANGE_K_HINT}"));
    }
    serde_json::from_value(value).map_err(|error| format!("the mutation cannot be read: {error}"))
}

fn edge_flange_sets_k(value: &Value) -> bool {
    match value.get("type").and_then(Value::as_str) {
        Some("add_sheet_edge_flange") => value.get("k").is_some(),
        Some("set_sheet_edge_flange_field") => {
            value.get("field").and_then(Value::as_str) == Some("k")
        }
        _ => false,
    }
}

/// Apply one mutation to a document text. The returned text is the document
/// re-serialised; the host parses it back into its own object.
pub fn apply_json(
    doc_json: &str,
    mutation_json: &str,
    context_json: &str,
) -> Result<String, String> {
    let mut source = IdSource::new(DRIVE_ID_SEED);
    let (doc, _) = apply_json_with_ids(doc_json, mutation_json, context_json, &mut |bytes| {
        source.mint(bytes)
    })?;
    serde_json::to_string(&doc)
        .map_err(|error| format!("the part document cannot be serialised: {error}"))
}

/// Apply one mutation to a document text with the caller's id source and
/// write the host envelope `{ doc, result }`: the changed document and the
/// reducer's report (null when it has none). A refused step is the
/// `{ok:false, code, message}` error text, as for `apply_json`.
pub fn apply_envelope_json(
    doc_json: &str,
    mutation_json: &str,
    context_json: &str,
    mint: &mut IdMint,
) -> Result<String, String> {
    let (doc, result) = apply_json_with_ids(doc_json, mutation_json, context_json, mint)?;
    serde_json::to_string(&json!({ "doc": doc, "result": result }))
        .map_err(|error| format!("the part document cannot be serialised: {error}"))
}

fn apply_json_with_ids(
    doc_json: &str,
    mutation_json: &str,
    context_json: &str,
    mint: &mut IdMint,
) -> Result<(Value, Value), String> {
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
    let result = mutation
        .apply_with_ids(&mut doc, &context, mint)
        .map_err(|refusal| {
            json!({
                "ok": false,
                "code": refusal.code.as_str(),
                "message": refusal.message,
            })
            .to_string()
        })?;
    Ok((doc, result))
}

/// The default plane a fresh construction plane carries.
pub(crate) fn default_plane_definition() -> Value {
    json!({ "mode": "offset", "plane": "@builtin_plane_front" })
}

/// Write the rollback bar, the port of `applySetRollback`: end-of-stack is the
/// absence of the key, a non-finite position is ignored whole.
fn set_rollback_value(doc: &mut Value, position: Option<f64>) {
    if let Some(value) = position {
        if !value.is_finite() {
            return;
        }
    }
    let feature_count = doc
        .get("features")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let Some(map) = doc.as_object_mut() else {
        return;
    };
    match position {
        None => {
            map.shift_remove("rollback");
        }
        Some(value) if value >= feature_count as f64 => {
            map.shift_remove("rollback");
        }
        Some(value) => {
            let value = value.max(0.0);
            let number = if value.fract() == 0.0 {
                Value::from(value as u64)
            } else {
                Value::from(value)
            };
            map.insert("rollback".to_string(), number);
        }
    }
}

/// Remove the projections and superfluous constraints a cleanup plan names,
/// exactly as `applyRemoveDanglingContent` filtered them: a driven or held row,
/// a live face projection, and a dormant face that still holds a usable cast
/// row stay. A dead face goes, and every constraint naming an id it removed
/// goes with it, driven or held, because both name nothing any more.
fn remove_dangling_content(
    doc: &mut Value,
    plans: &std::collections::BTreeMap<String, DanglingContent>,
) {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return;
    };
    for feature in features.iter_mut() {
        if feature.get("kind").and_then(Value::as_str) != Some("sketch") {
            continue;
        }
        let Some(feature_id) = feature.get("id").and_then(Value::as_str) else {
            continue;
        };
        let Some(plan) = plans.get(feature_id) else {
            continue;
        };
        let Some(rows) = feature.get("constraints").and_then(Value::as_array) else {
            continue;
        };
        let projections: std::collections::BTreeSet<&str> =
            plan.projections.iter().map(String::as_str).collect();
        let superfluous: std::collections::BTreeSet<&str> =
            plan.constraints.iter().map(String::as_str).collect();
        let mut removed_ids: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut kept: Vec<Value> = Vec::with_capacity(rows.len());
        for constraint in rows {
            let Some(row) = constraint.as_object() else {
                kept.push(constraint.clone());
                continue;
            };
            let id = row.get("id").and_then(Value::as_str).unwrap_or("");
            let driven = row.get("driven").and_then(Value::as_bool) == Some(true);
            let held = row.get("hold").and_then(Value::as_bool) == Some(true);
            let is_projection = row.get("kind").and_then(Value::as_str) == Some("projection");
            let dormant_face = row.get("dormant").and_then(Value::as_bool) == Some(true)
                && !sketch::projection::face_projection_has_usable_cast(row);
            let removable_projection = is_projection
                && projections.contains(id)
                && (row.get("target").is_some() || dormant_face);
            if removable_projection {
                if let Some(entity) = row
                    .get("target")
                    .and_then(Value::as_str)
                    .and_then(|target| target.strip_prefix('$'))
                {
                    removed_ids.insert(entity.to_string());
                }
                for member in row
                    .get("members")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flat_map(|members| members.values())
                    .filter_map(Value::as_str)
                {
                    removed_ids.insert(member.to_string());
                }
                continue;
            }
            if driven || held || !superfluous.contains(id) {
                kept.push(constraint.clone());
            }
        }
        let kept = if removed_ids.is_empty() {
            kept
        } else {
            kept.into_iter()
                .filter(|constraint| {
                    constraint.as_object().is_some_and(|row| {
                        !sketch::geometry::constraint_names_any(row, &removed_ids)
                    })
                })
                .collect()
        };
        if let Some(list) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
            *list = kept;
        }
    }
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

/// Run one piece-rewrite reducer with an `add_constraint` environment and
/// answer its report: the warnings in print order, and the planner's refusal.
fn piece_step(
    ctx: &PartContext,
    mint: &mut IdMint,
    step: impl FnOnce(&mut sketch::add_constraint::AddEnv) -> Result<Option<String>, Refusal>,
) -> Result<Value, Refusal> {
    let mut warnings = Vec::new();
    let mut env = sketch::add_constraint::AddEnv {
        brep_operands: &ctx.brep_operands,
        mint,
        warnings: &mut warnings,
    };
    let refused = step(&mut env)?;
    Ok(sketch::split::piece_report(&warnings, refused.as_deref()))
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

#[cfg(test)]
mod dangling_tests;

//! The assembly mutation vocabulary: one reducer per assembly editor operation.
//!
//! These are the Rust twins of `utils/assemblyMutations.ts` and of the policy
//! cells in `utils/assemblyOperations.ts`. The payloads keep the TypeScript
//! operation inputs' spellings (`docId`, `docRev`, `ref_a`, `limit_min`), so a
//! command or a drive step hands the same object to either side during the
//! parity window.
//!
//! Bake-then-apply is part of the variant that owns it, not a caller step: the
//! bake writes the last solve's poses into the seeds, then the operation edits
//! the baked document. A value no-op discards the bake entirely: the reducer
//! compares the operation's result against the baked doc and leaves the live
//! document alone. That is why every variant classifies as content-idempotent:
//! a document that did not move must never earn an undo entry, and the session's
//! no-op guard is the whole decision.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use doc_core::document::{Applied, Diagnostic, Document, Mutation, Rung};
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::assembly::{
    AssemblyDoc, AssemblyFeature, MateFeature, MateFeatureDef, MateOffset, MateRef, PartInstance,
    Transform3D,
};
use crate::kinds::{AssemblyFeatureKind, MateKind, MateRefField};
use crate::load::CURRENT_DOC_VERSION;
use crate::shared::NumberOrExpr;

/// The assembly origin has no tree eye, so a visibility write there is a lie.
/// Spelled here, not imported from the TypeScript builtins module, so the
/// refusal works in a headless run too.
pub const ASSEMBLY_ORIGIN_ID: &str = "AssemblyOrigin";

/// The pseudo-handle a mate ref uses for the assembly frame (TypeScript
/// `ASSEMBLY_HANDLE`). A pasted mate may name it beside the instances.
const ASSEMBLY_FRAME_HANDLE: &str = "__assembly";

const IDENTITY_TRANSFORM: Transform3D = Transform3D {
    tx: 0.0,
    ty: 0.0,
    tz: 0.0,
    qx: 0.0,
    qy: 0.0,
    qz: 0.0,
    qw: 1.0,
};

/// The explicit half of a new instance. The UI passes none of it and keeps the
/// minted handle and identity drop; a drive step passes the whole placement so
/// one step is one deterministic undo entry.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(default, deny_unknown_fields)]
pub struct AddPartInput {
    #[serde(rename = "docId")]
    pub doc_id: String,
    #[serde(rename = "docRev")]
    pub doc_rev: u32,
    #[serde(default, rename = "partId")]
    pub part_id: Option<String>,
    pub handle: Option<String>,
    #[serde(rename = "featureId")]
    pub feature_id: Option<String>,
    pub transform: Option<Transform3D>,
    pub fixed: Option<bool>,
}

/// A numeric position written by the inline instance editor.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct InstancePosition {
    pub tx: f64,
    pub ty: f64,
    pub tz: f64,
}

/// An orientation in degrees, the mate editor's authoring unit.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct EulerDeg {
    pub rx: f64,
    pub ry: f64,
    pub rz: f64,
}

/// A pose written in the same step as a mate reference.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct SnapPose {
    pub handle: String,
    pub transform: Transform3D,
}

/// The tunable half of a mate. `None` leaves a key untouched, `Some(None)`
/// deletes it and `Some(Some(value))` writes it. The outer and inner option are
/// separate because the TypeScript patch spells a clear as an explicitly
/// `undefined` key, which this crate's JSON normalisation sends as `null`;
/// an absent key and a deleted key must stay distinguishable or a keystroke
/// that clears one parameter would silently preserve it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct MatePatch {
    #[serde(
        default,
        deserialize_with = "nullable_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub flip: Option<Option<bool>>,
    #[serde(
        default,
        deserialize_with = "nullable_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub ratio: Option<Option<f64>>,
    #[serde(
        default,
        deserialize_with = "nullable_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub offset: Option<Option<MateOffset>>,
    #[serde(
        default,
        deserialize_with = "nullable_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub radius: Option<Option<NumberOrExpr>>,
    #[serde(
        default,
        deserialize_with = "nullable_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub angle: Option<Option<NumberOrExpr>>,
    #[serde(
        default,
        deserialize_with = "nullable_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub limit_min: Option<Option<NumberOrExpr>>,
    #[serde(
        default,
        deserialize_with = "nullable_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub limit_max: Option<Option<NumberOrExpr>>,
}

/// Distinguishes an absent field (`None`) from an explicit `null` (`Some(None)`).
fn nullable_field<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// One replayable assembly change, tagged by `type`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AssemblyMutation {
    /// Append one part instance for a workspace document.
    AddPart {
        #[serde(rename = "docId")]
        doc_id: String,
        #[serde(rename = "docRev")]
        doc_rev: u32,
        #[serde(default, rename = "partId", skip_serializing_if = "Option::is_none")]
        part_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        handle: Option<String>,
        #[serde(default, rename = "featureId", skip_serializing_if = "Option::is_none")]
        feature_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        transform: Option<Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fixed: Option<bool>,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// The split STEP import's batch twin: one entry and one solve for the set.
    AddParts {
        parts: Vec<AddPartInput>,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// The clipboard paste: append the instances, then the mates between them,
    /// as one step. The page mints every handle and id; a mate whose ref names
    /// neither a pasted nor an existing instance refuses the whole paste.
    PasteParts {
        parts: Vec<AddPartInput>,
        #[serde(default)]
        mates: Vec<MateFeature>,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// Copy an instance at its own pose; `fixed` and mates do not ride along.
    DuplicatePart {
        handle: String,
        #[serde(default, rename = "newHandle", skip_serializing_if = "Option::is_none")]
        new_handle: Option<String>,
        #[serde(default, rename = "featureId", skip_serializing_if = "Option::is_none")]
        feature_id: Option<String>,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// Drop the part-instance feature carrying this handle.
    DeletePart {
        handle: String,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// Show or hide one instance.
    SetPartVisible { handle: String, visible: bool },
    /// Show or hide one built-in plane. `label` is the undo row's text, resolved
    /// from the document by the TypeScript preflight that still owns the row.
    SetBuiltinVisible {
        id: String,
        visible: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// Toggle the instance-level fixed flag. The editor checkbox folds into the
    /// open session; the options menu calls the same payload as a one-shot.
    /// `set_part_fixed_oneshot` is the older wire spelling, accepted as an
    /// alias so the drive and the editor keep their payloads unchanged.
    #[serde(alias = "set_part_fixed_oneshot")]
    SetPartFixed {
        handle: String,
        fixed: bool,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// Write the instance's translation from the inline editor.
    SetPartPosition {
        handle: String,
        pos: InstancePosition,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// Write the instance's orientation from the inline editor, in degrees.
    SetPartRotation {
        handle: String,
        euler: EulerDeg,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// Snap an instance to the nearest 45-degree orientation and move its origin to the assembly origin.
    AlignPart {
        handle: String,
        euler: EulerDeg,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// Point an instance at another part document, or another part of one.
    /// The supplied `partId` always replaces the stored one; absent clears it.
    SetPartDoc {
        handle: String,
        #[serde(rename = "docId")]
        doc_id: String,
        #[serde(default, rename = "partId", skip_serializing_if = "Option::is_none")]
        part_id: Option<String>,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// A whole manipulated pose (a drag or gizmo commit), with the bake the
    /// gesture path composes before the write.
    SetPartTransform {
        handle: String,
        transform: Transform3D,
        #[serde(default)]
        transforms: BTreeMap<String, Transform3D>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        moved: Option<Vec<String>>,
    },
    /// Insert a mate. `id` is caller-minted so the same event can select it.
    AddMate {
        kind: MateKind,
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ref_a: Option<MateRef>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ref_b: Option<MateRef>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        patch: Option<MatePatch>,
    },
    /// One reference write, optionally with its parameter patch and the snapped
    /// moving pose, so undo restores ref, params and pose together.
    SetMateRef {
        id: String,
        field: MateRefField,
        #[serde(rename = "ref")]
        reference: MateRef,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        patch: Option<MatePatch>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snap: Option<SnapPose>,
    },
    /// Release one slot back to its freshly-authored state.
    ClearMateRef { id: String, field: MateRefField },
    /// Remove a mate.
    DeleteMate { id: String },
    /// Patch a mate's tunable parameters.
    UpdateMate {
        id: String,
        #[serde(default)]
        patch: MatePatch,
    },
    /// Move a part instance before another handle, or last among the parts.
    ReorderPart {
        #[serde(rename = "movingHandle")]
        moving_handle: String,
        #[serde(default, rename = "beforeHandle")]
        before_handle: Option<String>,
    },
    /// Move a mate feature before another, or last among the mates.
    ReorderMate {
        #[serde(rename = "movingId")]
        moving_id: String,
        #[serde(default, rename = "beforeId")]
        before_id: Option<String>,
    },
    /// Rename a mate; an absent or blank name re-mints its stable default.
    RenameMate {
        id: String,
        #[serde(default)]
        label: Option<String>,
    },
    /// Set one viewer option stored in the assembly document.
    SetViewOption { key: String, value: Value },
    /// Internal only: move the session's id stream to a recorded index. The
    /// engine's history clear rebuilds the session and uses this to keep ids
    /// from replaying over the retained document. It is not a wire payload and
    /// `parse_mutation` refuses it.
    #[cfg_attr(test, schemars(skip))]
    SeekIds { index: u64 },
}

/// The keys each wire variant accepts. The enum itself cannot carry
/// `deny_unknown_fields`: a misspelled key would otherwise deserialise as a
/// default and report ok while changing nothing, which an MCP caller cannot
/// tell from a real no-op. The whitelist is checked before the typed parse.
fn allowed_keys(kind: &str) -> Option<&'static [&'static str]> {
    Some(match kind {
        "add_part" => &[
            "type",
            "docId",
            "docRev",
            "partId",
            "handle",
            "featureId",
            "transform",
            "fixed",
            "transforms",
            "moved",
        ],
        "add_parts" => &["type", "parts", "transforms", "moved"],
        "paste_parts" => &["type", "parts", "mates", "transforms", "moved"],
        "duplicate_part" => &[
            "type",
            "handle",
            "newHandle",
            "featureId",
            "transforms",
            "moved",
        ],
        "delete_part" => &["type", "handle", "transforms", "moved"],
        "set_part_visible" => &["type", "handle", "visible"],
        "set_builtin_visible" => &["type", "id", "visible", "label"],
        "set_part_fixed" | "set_part_fixed_oneshot" => {
            &["type", "handle", "fixed", "transforms", "moved"]
        }
        "set_part_position" => &["type", "handle", "pos", "transforms", "moved"],
        "set_part_rotation" => &["type", "handle", "euler", "transforms", "moved"],
        "align_part" => &["type", "handle", "euler", "transforms", "moved"],
        "set_part_doc" => &["type", "handle", "docId", "partId", "transforms", "moved"],
        "set_part_transform" => &["type", "handle", "transform", "transforms", "moved"],
        "add_mate" => &["type", "kind", "id", "label", "ref_a", "ref_b", "patch"],
        "set_mate_ref" => &["type", "id", "field", "ref", "patch", "snap"],
        "clear_mate_ref" => &["type", "id", "field"],
        "delete_mate" => &["type", "id"],
        "update_mate" => &["type", "id", "patch"],
        "reorder_part" => &["type", "movingHandle", "beforeHandle"],
        "reorder_mate" => &["type", "movingId", "beforeId"],
        "rename_mate" => &["type", "id", "label"],
        "set_view_option" => &["type", "key", "value"],
        _ => return None,
    })
}

fn check_keys(value: &Value) -> Result<(), String> {
    let Some(object) = value.as_object() else {
        return Err("the mutation must be an object".to_string());
    };
    let Some(kind) = object.get("type").and_then(Value::as_str) else {
        // Let serde produce the missing-tag diagnostic.
        return Ok(());
    };
    let Some(allowed) = allowed_keys(kind) else {
        if kind == "seek_ids" {
            return Err("unknown variant `seek_ids`".to_string());
        }
        // Let serde produce the unknown-variant diagnostic.
        return Ok(());
    };
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("unknown field `{key}` in `{kind}` mutation"));
        }
    }
    Ok(())
}

/// Parse one mutation with the wire-key whitelist. Everything the engine
/// accepts from a journal, a drive step or MCP crosses this function.
pub fn parse_mutation(json: &str) -> Result<AssemblyMutation, String> {
    let value: Value = serde_json::from_str(json).map_err(|error| error.to_string())?;
    parse_mutation_value(value)
}

pub fn parse_mutation_value(value: Value) -> Result<AssemblyMutation, String> {
    check_keys(&value)?;
    serde_json::from_value(value).map_err(|error| error.to_string())
}

/// Parse an `execute_group` payload, checking every element's keys.
pub fn parse_mutations(json: &str) -> Result<Vec<AssemblyMutation>, String> {
    let values: Vec<Value> = serde_json::from_str(json).map_err(|error| error.to_string())?;
    values.into_iter().map(parse_mutation_value).collect()
}

impl AssemblyMutation {
    /// The label the undo row shows. `set_builtin_visible` carries the resolved
    /// text because only the document knows whether the row is the origin or a
    /// plane; every other operation names one row.
    pub fn label(&self) -> String {
        match self {
            Self::AddPart { .. } | Self::AddParts { .. } => "Add part",
            Self::PasteParts { .. } => "Paste parts",
            Self::DuplicatePart { .. } => "Duplicate part",
            Self::DeletePart { .. } => "Delete part",
            Self::SetPartVisible { .. } => "Toggle visibility",
            Self::SetBuiltinVisible { label, .. } => {
                label.as_deref().unwrap_or("Toggle built-in visibility")
            }
            Self::SetPartFixed { .. } => "Fix/unfix part",
            Self::SetPartPosition { .. } => "Set position",
            Self::SetPartRotation { .. } => "Set rotation",
            Self::AlignPart { .. } => "Align part",
            Self::SetPartDoc { .. } => "Replace part",
            Self::SetPartTransform { .. } => "Move part",
            Self::AddMate { .. } => "Add mate",
            Self::SetMateRef { .. } => "Pick mate reference",
            Self::ClearMateRef { .. } => "Clear mate reference",
            Self::DeleteMate { .. } => "Delete mate",
            Self::UpdateMate { .. } => "Edit mate",
            Self::ReorderPart { .. } => "Reorder part",
            Self::ReorderMate { .. } => "Reorder mate",
            Self::RenameMate { .. } => "Rename mate",
            Self::SetViewOption { .. } => "Set view option",
            Self::SeekIds { .. } => "Seek ids",
        }
        .to_string()
    }

    /// Exhaustive, like `PartMutation::idempotent`. Every assembly operation is
    /// content-idempotent: a creator appends and therefore always differs, and
    /// a removal or setter whose target is absent writes nothing. The session's
    /// no-op guard is the decision for all of them, which is what keeps a value
    /// no-op from charging an undo entry in the editor and the drive alike.
    pub fn idempotent(&self) -> bool {
        match self {
            Self::AddPart { .. }
            | Self::AddParts { .. }
            | Self::PasteParts { .. }
            | Self::DuplicatePart { .. }
            | Self::DeletePart { .. }
            | Self::SetPartVisible { .. }
            | Self::SetBuiltinVisible { .. }
            | Self::SetPartFixed { .. }
            | Self::SetPartPosition { .. }
            | Self::SetPartRotation { .. }
            | Self::AlignPart { .. }
            | Self::SetPartDoc { .. }
            | Self::SetPartTransform { .. }
            | Self::AddMate { .. }
            | Self::SetMateRef { .. }
            | Self::ClearMateRef { .. }
            | Self::DeleteMate { .. }
            | Self::UpdateMate { .. }
            | Self::ReorderPart { .. }
            | Self::ReorderMate { .. }
            | Self::RenameMate { .. }
            | Self::SetViewOption { .. }
            | Self::SeekIds { .. } => true,
        }
    }

    fn apply_reducer(&self, doc: &mut AssemblyDoc, ids: &mut IdSource) -> Result<(), Refusal> {
        match self {
            Self::AddPart {
                doc_id,
                doc_rev,
                part_id,
                handle,
                feature_id,
                transform,
                fixed,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                append_part_instance(
                    next,
                    &AddPartInput {
                        doc_id: doc_id.clone(),
                        doc_rev: *doc_rev,
                        part_id: part_id.clone(),
                        handle: handle.clone(),
                        feature_id: feature_id.clone(),
                        transform: transform.clone(),
                        fixed: *fixed,
                    },
                    ids,
                );
                Ok(())
            }),
            Self::AddParts {
                parts,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                for part in parts {
                    append_part_instance(next, part, ids);
                }
                Ok(())
            }),
            Self::PasteParts {
                parts,
                mates,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                for part in parts {
                    refuse_taken_identity(next, part)?;
                    append_part_instance(next, part, ids);
                }
                paste_mates(next, mates)
            }),
            Self::DuplicatePart {
                handle,
                new_handle,
                feature_id,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                duplicate_instance(
                    next,
                    handle,
                    new_handle.as_deref(),
                    feature_id.as_deref(),
                    ids,
                );
                Ok(())
            }),
            Self::DeletePart {
                handle,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                remove_instance(next, handle);
                Ok(())
            }),
            Self::SetPartVisible { handle, visible } => {
                set_instance_visible(doc, handle, *visible);
                Ok(())
            }
            Self::SetBuiltinVisible { id, visible, .. } => set_builtin_visible(doc, id, *visible),
            Self::SetPartFixed {
                handle,
                fixed,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                *next = set_instance_fixed_from_solved(
                    next,
                    handle,
                    *fixed,
                    transforms,
                    moved.as_deref(),
                );
                Ok(())
            }),
            Self::SetPartPosition {
                handle,
                pos,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                set_instance_position(next, handle, *pos);
                Ok(())
            }),
            Self::SetPartRotation {
                handle,
                euler,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                set_instance_rotation(next, handle, *euler);
                Ok(())
            }),
            Self::AlignPart {
                handle,
                euler,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                set_instance_aligned(next, handle, *euler);
                Ok(())
            }),
            Self::SetPartDoc {
                handle,
                doc_id,
                part_id,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                set_instance_part_doc(next, handle, doc_id, part_id.as_deref());
                Ok(())
            }),
            Self::SetPartTransform {
                handle,
                transform,
                transforms,
                moved,
            } => with_bake(doc, transforms, moved.as_deref(), |next| {
                set_instance_transform(next, handle, transform);
                Ok(())
            }),
            Self::AddMate {
                kind,
                id,
                label,
                ref_a,
                ref_b,
                patch,
            } => {
                append_mate(
                    doc,
                    *kind,
                    id,
                    label.clone(),
                    ref_a.as_ref(),
                    ref_b.as_ref(),
                    patch.as_ref(),
                );
                Ok(())
            }
            Self::SetMateRef {
                id,
                field,
                reference,
                patch,
                snap,
            } => {
                set_mate_ref(doc, id, *field, reference);
                if let Some(patch) = patch {
                    update_mate(doc, id, patch);
                }
                if let Some(snap) = snap {
                    set_instance_transform(doc, &snap.handle, &snap.transform);
                }
                Ok(())
            }
            Self::ClearMateRef { id, field } => {
                clear_mate_ref(doc, id, *field);
                Ok(())
            }
            Self::DeleteMate { id } => {
                remove_mate(doc, id);
                Ok(())
            }
            Self::UpdateMate { id, patch } => {
                update_mate(doc, id, patch);
                Ok(())
            }
            Self::ReorderPart {
                moving_handle,
                before_handle,
            } => {
                move_instance(doc, moving_handle, before_handle.as_deref());
                Ok(())
            }
            Self::ReorderMate {
                moving_id,
                before_id,
            } => {
                move_mate(doc, moving_id, before_id.as_deref());
                Ok(())
            }
            Self::RenameMate { id, label } => {
                set_mate_label(doc, id, label.as_deref());
                Ok(())
            }
            Self::SetViewOption { key, value } => {
                crate::doc::view::apply_option(&mut doc.view, key, value)
            }
            Self::SeekIds { index } => {
                ids.seek(*index);
                Ok(())
            }
        }
    }
}

impl Mutation<AssemblyDoc> for AssemblyMutation {
    fn label(&self) -> String {
        AssemblyMutation::label(self)
    }

    fn idempotent(&self) -> bool {
        AssemblyMutation::idempotent(self)
    }

    fn apply(
        &self,
        doc: &mut AssemblyDoc,
        _ctx: &(),
        ids: &mut IdSource,
    ) -> Result<Applied, Refusal> {
        self.apply_reducer(doc, ids)?;
        Ok(Applied::empty())
    }
}

impl Document for AssemblyDoc {
    const KIND: &'static str = "assembly";
    const FORMAT: u32 = CURRENT_DOC_VERSION;

    type Context = ();

    fn rungs() -> &'static [Rung] {
        // The assembly ladder lives in `crate::load`, over `serde_json::Value`:
        // a stored assembly carries retired mate shapes the closed mirror cannot
        // read. This impl only supplies the type the session needs, and the
        // engine runs the real gate before it builds the session.
        static RUNGS: [Rung; 0] = [];
        &RUNGS
    }

    fn validate(&self, _ctx: &Self::Context) -> Vec<Diagnostic> {
        // The field checks are `crate::load::load`'s; the engine never reaches
        // a session with a document that has not crossed them.
        Vec::new()
    }
}

// ─── bake ───

fn with_bake(
    doc: &mut AssemblyDoc,
    transforms: &BTreeMap<String, Transform3D>,
    moved: Option<&[String]>,
    op: impl FnOnce(&mut AssemblyDoc) -> Result<(), Refusal>,
) -> Result<(), Refusal> {
    let baked = bake_solved_transforms(doc, transforms, moved);
    let mut next = baked.clone();
    op(&mut next)?;
    // A value no-op discards the bake, exactly as the TypeScript plan measures
    // `changed` against the baked doc and returns before the funnel. Applying
    // the bake alone would charge an entry whose whole diff is the refresh.
    if next != baked {
        *doc = next;
    }
    Ok(())
}

/// Freeze the poses the solve moved into the instances' seeds. A fixed
/// instance's seed is authored truth, so the bake never overwrites it. An
/// absent `moved` means no report reached the caller and every solved pose is
/// written; an empty list writes none.
fn bake_solved_transforms(
    doc: &AssemblyDoc,
    transforms: &BTreeMap<String, Transform3D>,
    moved: Option<&[String]>,
) -> AssemblyDoc {
    let features = features(doc)
        .iter()
        .map(|feature| {
            let Some(instance) = feature
                .instance
                .as_ref()
                .filter(|_| feature.kind == AssemblyFeatureKind::PartInstance)
            else {
                return feature.clone();
            };
            if instance.fixed == Some(true) {
                return feature.clone();
            }
            let Some(solved) = transforms.get(&instance.handle) else {
                return feature.clone();
            };
            if let Some(moved) = moved {
                if !moved.iter().any(|handle| handle == &instance.handle) {
                    return feature.clone();
                }
            }
            let mut next = feature.clone();
            let mut instance = instance.clone();
            instance.transform = solved.clone();
            next.instance = Some(instance);
            next
        })
        .collect();
    let mut next = doc.clone();
    next.features = Some(features);
    next
}

/// The fixed-flag toggle that keeps the seeds in step with the screen: every
/// non-fixed instance the solve moved is baked, and the toggled instance's own
/// solved pose is frozen too (that is the point of the call). An absent `fixed`
/// means false, so re-setting false neither materializes the key nor charges a
/// dead undo entry.
fn set_instance_fixed_from_solved(
    doc: &AssemblyDoc,
    handle: &str,
    fixed: bool,
    transforms: &BTreeMap<String, Transform3D>,
    moved: Option<&[String]>,
) -> AssemblyDoc {
    let features = features(doc)
        .iter()
        .map(|feature| {
            let Some(instance) = feature
                .instance
                .as_ref()
                .filter(|_| feature.kind == AssemblyFeatureKind::PartInstance)
            else {
                return feature.clone();
            };
            if instance.fixed == Some(true) && instance.handle != handle {
                return feature.clone();
            }
            let solved = transforms.get(&instance.handle);
            let did_move = solved.is_some()
                && moved.is_none_or(|moved| moved.iter().any(|m| m == &instance.handle));
            let is_target = instance.handle == handle;
            let flag_changed = is_target && instance.fixed.unwrap_or(false) != fixed;
            if !did_move && !flag_changed {
                return feature.clone();
            }
            let mut next = feature.clone();
            let mut instance = instance.clone();
            if did_move {
                instance.transform = solved.expect("checked above").clone();
            }
            instance.fixed = if flag_changed {
                Some(fixed)
            } else {
                instance.fixed
            };
            next.instance = Some(instance);
            next
        })
        .collect();
    let mut next = doc.clone();
    next.features = Some(features);
    next
}

// ─── part instances ───

fn features(doc: &AssemblyDoc) -> &[AssemblyFeature] {
    doc.features.as_deref().unwrap_or(&[])
}

fn features_mut(doc: &mut AssemblyDoc) -> &mut Vec<AssemblyFeature> {
    doc.features.get_or_insert_with(Vec::new)
}

fn existing_handles(doc: &AssemblyDoc) -> BTreeSet<String> {
    features(doc)
        .iter()
        .filter(|feature| feature.kind == AssemblyFeatureKind::PartInstance)
        .filter_map(|feature| {
            feature
                .instance
                .as_ref()
                .map(|instance| instance.handle.clone())
        })
        .collect()
}

fn mint_instance_handle(doc: &AssemblyDoc, ids: &mut IdSource) -> String {
    let taken = existing_handles(doc);
    loop {
        let handle = ids.mint(8);
        if !taken.contains(&handle) {
            return handle;
        }
    }
}

fn append_part_instance(doc: &mut AssemblyDoc, part: &AddPartInput, ids: &mut IdSource) {
    let instance = PartInstance {
        handle: part
            .handle
            .clone()
            .unwrap_or_else(|| mint_instance_handle(doc, ids)),
        doc_id: part.doc_id.clone(),
        part_id: part.part_id.clone(),
        doc_rev: part.doc_rev,
        transform: part.transform.clone().unwrap_or(IDENTITY_TRANSFORM),
        visible: Some(true),
        fixed: part.fixed,
    };
    let feature = AssemblyFeature {
        id: part.feature_id.clone().unwrap_or_else(|| ids.mint(18)),
        kind: AssemblyFeatureKind::PartInstance,
        instance: Some(instance),
        mate: None,
        definition: None,
        visible: None,
    };
    features_mut(doc).push(feature);
}

fn find_instance(doc: &AssemblyDoc, handle: &str) -> Option<PartInstance> {
    features(doc).iter().find_map(|feature| {
        if feature.kind != AssemblyFeatureKind::PartInstance {
            return None;
        }
        feature
            .instance
            .as_ref()
            .filter(|instance| instance.handle == handle)
            .cloned()
    })
}

fn duplicate_instance(
    doc: &mut AssemblyDoc,
    handle: &str,
    new_handle: Option<&str>,
    feature_id: Option<&str>,
    ids: &mut IdSource,
) {
    let Some(source) = find_instance(doc, handle) else {
        return;
    };
    let instance = PartInstance {
        handle: new_handle
            .map(str::to_string)
            .unwrap_or_else(|| mint_instance_handle(doc, ids)),
        doc_id: source.doc_id.clone(),
        part_id: source.part_id.clone(),
        doc_rev: source.doc_rev,
        transform: source.transform.clone(),
        visible: Some(source.visible.unwrap_or(true)),
        // `fixed` is a claim about one part anchoring the assembly, so a second
        // fixed copy at the same pose would over-constrain the solve.
        fixed: None,
    };
    let feature = AssemblyFeature {
        id: feature_id
            .map(str::to_string)
            .unwrap_or_else(|| ids.mint(18)),
        kind: AssemblyFeatureKind::PartInstance,
        instance: Some(instance),
        mate: None,
        definition: None,
        visible: None,
    };
    features_mut(doc).push(feature);
}

fn remove_instance(doc: &mut AssemblyDoc, handle: &str) {
    let list: Vec<AssemblyFeature> = features(doc)
        .iter()
        .filter(|feature| {
            !(feature.kind == AssemblyFeatureKind::PartInstance
                && feature
                    .instance
                    .as_ref()
                    .is_some_and(|instance| instance.handle == handle))
        })
        .cloned()
        .collect();
    doc.features = Some(list);
}

fn update_instance(
    doc: &mut AssemblyDoc,
    handle: &str,
    patch: impl Fn(&PartInstance) -> PartInstance,
) {
    let list: Vec<AssemblyFeature> = features(doc)
        .iter()
        .map(|feature| {
            if feature.kind != AssemblyFeatureKind::PartInstance {
                return feature.clone();
            }
            let Some(instance) = feature
                .instance
                .as_ref()
                .filter(|instance| instance.handle == handle)
            else {
                return feature.clone();
            };
            let mut next = feature.clone();
            next.instance = Some(patch(instance));
            next
        })
        .collect();
    doc.features = Some(list);
}

fn set_instance_visible(doc: &mut AssemblyDoc, handle: &str, visible: bool) {
    update_instance(doc, handle, |instance| {
        let mut next = instance.clone();
        next.visible = Some(visible);
        next
    });
}

fn set_instance_transform(doc: &mut AssemblyDoc, handle: &str, transform: &Transform3D) {
    update_instance(doc, handle, |instance| {
        if instance.fixed == Some(true) {
            return instance.clone();
        }
        let mut next = instance.clone();
        next.transform = transform.clone();
        next
    });
}

fn set_instance_position(doc: &mut AssemblyDoc, handle: &str, pos: InstancePosition) {
    // A manual position edit is an explicit reseat, not a solver manipulation,
    // so the `fixed` pin must not veto it.
    update_instance(doc, handle, |instance| {
        let mut next = instance.clone();
        next.transform.tx = pos.tx;
        next.transform.ty = pos.ty;
        next.transform.tz = pos.tz;
        next
    });
}

fn euler_quat(euler: EulerDeg) -> [f64; 4] {
    quat_from_euler_xyz([
        euler.rx * std::f64::consts::PI / 180.0,
        euler.ry * std::f64::consts::PI / 180.0,
        euler.rz * std::f64::consts::PI / 180.0,
    ])
}

fn set_instance_rotation(doc: &mut AssemblyDoc, handle: &str, euler: EulerDeg) {
    let [qx, qy, qz, qw] = euler_quat(euler);
    update_instance(doc, handle, |instance| {
        let mut next = instance.clone();
        next.transform.qx = qx;
        next.transform.qy = qy;
        next.transform.qz = qz;
        next.transform.qw = qw;
        next
    });
}

fn set_instance_aligned(doc: &mut AssemblyDoc, handle: &str, euler: EulerDeg) {
    // Snap is an explicit manual reseat, like the numeric position and rotation
    // fields, so the `fixed` pin must not veto it.
    let [qx, qy, qz, qw] = euler_quat(euler);
    update_instance(doc, handle, |instance| {
        let mut next = instance.clone();
        next.transform.tx = 0.0;
        next.transform.ty = 0.0;
        next.transform.tz = 0.0;
        next.transform.qx = qx;
        next.transform.qy = qy;
        next.transform.qz = qz;
        next.transform.qw = qw;
        next
    });
}

fn set_instance_part_doc(doc: &mut AssemblyDoc, handle: &str, doc_id: &str, part_id: Option<&str>) {
    update_instance(doc, handle, |instance| {
        let mut next = instance.clone();
        next.doc_id = doc_id.to_string();
        // Absent clears the reference: an assembly target carries none, and
        // a legacy rebind to a single-part document resolves it at solve time.
        next.part_id = part_id.map(str::to_string);
        // `doc_rev` was the old part's placement provenance and says nothing
        // about the new one, so it resets.
        next.doc_rev = 0;
        next
    });
}

fn set_builtin_visible(doc: &mut AssemblyDoc, id: &str, visible: bool) -> Result<(), Refusal> {
    if id == ASSEMBLY_ORIGIN_ID {
        return Err(Refusal::refused("The assembly origin is always shown"));
    }
    let list: Vec<AssemblyFeature> = features(doc)
        .iter()
        .map(|feature| {
            if feature.id == id && feature.kind == AssemblyFeatureKind::Plane {
                let mut next = feature.clone();
                next.visible = Some(visible);
                next
            } else {
                feature.clone()
            }
        })
        .collect();
    doc.features = Some(list);
    Ok(())
}

// ─── mates ───

fn mate_kind_label(kind: MateKind) -> &'static str {
    match kind {
        MateKind::Fixed => "Fixed",
        MateKind::Sliding => "Sliding",
        MateKind::Rotating => "Rotating",
        MateKind::SlidingRotating => "Sliding + Rotating",
        MateKind::Spherical => "Spherical",
        MateKind::Parallel => "Parallel",
        MateKind::ParallelPlaneDistance => "Parallel at distance",
        MateKind::Tangential => "Tangential",
        MateKind::CopyRotation => "Copy rotation",
    }
}

/// The stable default display name for a mate: the kind's label and the lowest
/// one-based ordinal its same-kind siblings do not already use. `except_id`
/// excludes the mate being renamed, so clearing a name takes its own slot back.
fn default_mate_name(doc: &AssemblyDoc, kind: MateKind, except_id: Option<&str>) -> String {
    let label = mate_kind_label(kind);
    let prefix = format!("{label} ");
    let mut used = BTreeSet::new();
    for feature in features(doc) {
        if feature.kind != AssemblyFeatureKind::Mate
            || feature.id == except_id.unwrap_or("")
            || feature.mate.as_ref().map(|mate| mate.kind) != Some(kind)
        {
            continue;
        }
        let Some(stored) = feature.mate.as_ref().and_then(|mate| mate.label.as_deref()) else {
            continue;
        };
        let Some(suffix) = stored.strip_prefix(&prefix) else {
            continue;
        };
        if !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit()) {
            if let Ok(ordinal) = suffix.parse::<u128>() {
                used.insert(ordinal);
            }
        }
    }
    let mut ordinal: u128 = 1;
    while used.contains(&ordinal) {
        ordinal += 1;
    }
    format!("{label} {ordinal}")
}

fn empty_mate_ref() -> MateRef {
    MateRef {
        part: String::new(),
        anchor: String::new(),
        anchor_descriptor: None,
        axis_anchor: None,
        axis_descriptor: None,
    }
}

fn append_mate(
    doc: &mut AssemblyDoc,
    kind: MateKind,
    id: &str,
    label: Option<String>,
    ref_a: Option<&MateRef>,
    ref_b: Option<&MateRef>,
    patch: Option<&MatePatch>,
) {
    let mut mate = MateFeatureDef {
        kind,
        label: Some(label.unwrap_or_else(|| default_mate_name(doc, kind, None))),
        ref_a: ref_a.cloned().unwrap_or_else(empty_mate_ref),
        ref_b: ref_b.cloned().unwrap_or_else(empty_mate_ref),
        flip: None,
        ratio: None,
        offset: None,
        angle: None,
        radius: None,
        limit_min: None,
        limit_max: None,
    };
    if let Some(patch) = patch {
        apply_mate_patch(&mut mate, patch);
    }
    let feature = AssemblyFeature {
        id: id.to_string(),
        kind: AssemblyFeatureKind::Mate,
        instance: None,
        mate: Some(mate),
        definition: None,
        visible: None,
    };
    features_mut(doc).push(feature);
}

/// A paste names its own handles and feature ids so the page can select and
/// remap them; one that collides with the document would make two rows share an
/// identity, which every handle-keyed map downstream reads as one part.
fn refuse_taken_identity(doc: &AssemblyDoc, part: &AddPartInput) -> Result<(), Refusal> {
    if let Some(handle) = part.handle.as_deref() {
        if existing_handles(doc).contains(handle) {
            return Err(Refusal::refused(format!(
                "The pasted part handle {handle} is already in the assembly"
            )));
        }
    }
    if let Some(id) = part.feature_id.as_deref() {
        if features(doc).iter().any(|feature| feature.id == id) {
            return Err(Refusal::refused(format!(
                "The pasted feature id {id} is already in the assembly"
            )));
        }
    }
    Ok(())
}

/// Append the pasted mates after the pasted instances. Every ref must name an
/// instance already in the document (the batch was appended first) or the
/// assembly frame: a clip carries only mates internal to the copy, so a ref to
/// anything else is a hand edit or a stale clip, and the whole paste refuses
/// rather than landing a mate that points nowhere. A mate without a label gets
/// the next free default name, minted against the mates appended before it.
fn paste_mates(doc: &mut AssemblyDoc, mates: &[MateFeature]) -> Result<(), Refusal> {
    for pasted in mates {
        if features(doc).iter().any(|feature| feature.id == pasted.id) {
            return Err(Refusal::refused(format!(
                "The pasted mate id {} is already in the assembly",
                pasted.id
            )));
        }
        let handles = existing_handles(doc);
        for reference in [&pasted.mate.ref_a, &pasted.mate.ref_b] {
            if reference.part != ASSEMBLY_FRAME_HANDLE && !handles.contains(&reference.part) {
                return Err(Refusal::refused(format!(
                    "A pasted mate names part {:?}, which is not in the assembly",
                    reference.part
                )));
            }
        }
        let mut mate = pasted.mate.clone();
        if mate
            .label
            .as_deref()
            .is_none_or(|label| label.trim().is_empty())
        {
            mate.label = Some(default_mate_name(doc, mate.kind, None));
        }
        features_mut(doc).push(AssemblyFeature {
            id: pasted.id.clone(),
            kind: AssemblyFeatureKind::Mate,
            instance: None,
            mate: Some(mate),
            definition: None,
            visible: None,
        });
    }
    Ok(())
}

fn remove_mate(doc: &mut AssemblyDoc, id: &str) {
    let list: Vec<AssemblyFeature> = features(doc)
        .iter()
        .filter(|feature| !(feature.kind == AssemblyFeatureKind::Mate && feature.id == id))
        .cloned()
        .collect();
    doc.features = Some(list);
}

fn update_mate_feature(doc: &mut AssemblyDoc, id: &str, patch: impl Fn(&mut MateFeatureDef)) {
    let list: Vec<AssemblyFeature> = features(doc)
        .iter()
        .map(|feature| {
            if feature.kind != AssemblyFeatureKind::Mate || feature.id != id {
                return feature.clone();
            }
            let Some(mate) = feature.mate.as_ref() else {
                return feature.clone();
            };
            let mut next = feature.clone();
            let mut next_mate = mate.clone();
            patch(&mut next_mate);
            next.mate = Some(next_mate);
            next
        })
        .collect();
    doc.features = Some(list);
}

fn apply_mate_patch(mate: &mut MateFeatureDef, patch: &MatePatch) {
    if let Some(value) = &patch.flip {
        mate.flip = *value;
    }
    if let Some(value) = &patch.ratio {
        mate.ratio = *value;
    }
    if let Some(value) = &patch.offset {
        mate.offset = value.clone();
    }
    if let Some(value) = &patch.radius {
        mate.radius = value.clone();
    }
    if let Some(value) = &patch.angle {
        mate.angle = value.clone();
    }
    if let Some(value) = &patch.limit_min {
        mate.limit_min = value.clone();
    }
    if let Some(value) = &patch.limit_max {
        mate.limit_max = value.clone();
    }
}

fn update_mate(doc: &mut AssemblyDoc, id: &str, patch: &MatePatch) {
    update_mate_feature(doc, id, |mate| apply_mate_patch(mate, patch));
}

fn set_mate_label(doc: &mut AssemblyDoc, id: &str, label: Option<&str>) {
    let kind = features(doc)
        .iter()
        .find(|feature| feature.kind == AssemblyFeatureKind::Mate && feature.id == id)
        .and_then(|feature| feature.mate.as_ref().map(|mate| mate.kind));
    let Some(kind) = kind else {
        return;
    };
    let resolved = match label {
        Some(text) if !text.trim().is_empty() => text.to_string(),
        _ => default_mate_name(doc, kind, Some(id)),
    };
    update_mate_feature(doc, id, |mate| mate.label = Some(resolved.clone()));
}

fn set_mate_ref(doc: &mut AssemblyDoc, id: &str, field: MateRefField, reference: &MateRef) {
    update_mate_feature(doc, id, |mate| match field {
        MateRefField::RefA => mate.ref_a = reference.clone(),
        MateRefField::RefB => mate.ref_b = reference.clone(),
    });
}

fn clear_mate_ref(doc: &mut AssemblyDoc, id: &str, field: MateRefField) {
    set_mate_ref(doc, id, field, &empty_mate_ref());
}

// ─── reordering ───

fn feature_id_for_instance(doc: &AssemblyDoc, handle: &str) -> Option<String> {
    features(doc).iter().find_map(|feature| {
        if feature.kind == AssemblyFeatureKind::PartInstance
            && feature
                .instance
                .as_ref()
                .is_some_and(|instance| instance.handle == handle)
        {
            Some(feature.id.clone())
        } else {
            None
        }
    })
}

/// Move `moving_id` immediately before `before_id` in the authored feature
/// order, or past the last sibling of its own kind when `before_id` is absent.
fn reorder_feature(doc: &mut AssemblyDoc, moving_id: &str, before_id: Option<&str>) {
    let list = features(doc);
    let Some(from) = list.iter().position(|feature| feature.id == moving_id) else {
        return;
    };
    if before_id == Some(moving_id) {
        return;
    }
    let moving = list[from].clone();
    let without: Vec<AssemblyFeature> = list
        .iter()
        .enumerate()
        .filter(|(index, _)| *index != from)
        .map(|(_, feature)| feature.clone())
        .collect();
    let insert_at = match before_id {
        None => {
            let mut last: Option<usize> = None;
            for (index, feature) in without.iter().enumerate() {
                if feature.kind == moving.kind {
                    last = Some(index);
                }
            }
            last.map(|index| index + 1).unwrap_or(0)
        }
        Some(before_id) => match without.iter().position(|feature| feature.id == before_id) {
            Some(index) => index,
            None => return,
        },
    };
    let mut next = Vec::with_capacity(without.len() + 1);
    next.extend(without.iter().take(insert_at).cloned());
    next.push(moving);
    next.extend(without.iter().skip(insert_at).cloned());
    doc.features = Some(next);
}

fn move_instance(doc: &mut AssemblyDoc, moving_handle: &str, before_handle: Option<&str>) {
    let Some(moving_id) = feature_id_for_instance(doc, moving_handle) else {
        return;
    };
    let before_id = match before_handle {
        None => None,
        Some(handle) => match feature_id_for_instance(doc, handle) {
            Some(id) => Some(id),
            None => return,
        },
    };
    reorder_feature(doc, &moving_id, before_id.as_deref());
}

fn move_mate(doc: &mut AssemblyDoc, moving_id: &str, before_id: Option<&str>) {
    reorder_feature(doc, moving_id, before_id);
}

// ─── quaternion math ───

/// The TypeScript `quatFromAxisAngle` for a unit axis, which is the only shape
/// the Euler helper uses. `hypot` over the axis is exactly 1 for those axes.
fn quat_from_axis_angle(axis: [f64; 3], angle: f64) -> [f64; 4] {
    let n = (axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]).sqrt();
    if n == 0.0 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let half = angle / 2.0;
    let s = half.sin() / n;
    [axis[0] * s, axis[1] * s, axis[2] * s, half.cos()]
}

fn quat_multiply(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    let [ax, ay, az, aw] = a;
    let [bx, by, bz, bw] = b;
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
}

fn quat_normalize(q: [f64; 4]) -> [f64; 4] {
    let n = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
    if n == 0.0 || !n.is_finite() {
        return [0.0, 0.0, 0.0, 1.0];
    }
    [q[0] / n, q[1] / n, q[2] / n, q[3] / n]
}

/// Extrinsic XYZ (radians) to a quaternion, `q = qz * qy * qx`: rotate about
/// world X first, then world Y, then world Z.
fn quat_from_euler_xyz(euler: [f64; 3]) -> [f64; 4] {
    let [rx, ry, rz] = euler;
    let qx = quat_from_axis_angle([1.0, 0.0, 0.0], rx);
    let qy = quat_from_axis_angle([0.0, 1.0, 0.0], ry);
    let qz = quat_from_axis_angle([0.0, 0.0, 1.0], rz);
    quat_normalize(quat_multiply(qz, quat_multiply(qy, qx)))
}

//! The part and assembly load gate: read the version, run the migration rungs
//! over JSON, settle the every-load cleanups, then validate by field.
//!
//! Rungs operate on `serde_json::Value`, never on the typed mirror: a stored
//! document carries retired shapes the closed `PartFeature` cannot read, and a
//! newer document may carry fields this build does not know. The typed mirror
//! stays the schema and the generated view; the load gate is the same walk the
//! TypeScript document boundary used to perform.

pub mod checks;
pub(crate) mod eval;
#[cfg(test)]
mod golden_tests;
pub(crate) mod rungs;
pub(crate) mod tables;
#[cfg(test)]
mod type_readable;
mod validate;

use doc_core::document::SkippedFeature;
use serde_json::Value;

pub use checks::{
    LoadRefusal, CURRENT_DOC_VERSION, MAX_ARRAY_CELLS, MAX_ARRAY_COUNT, MAX_EXPRESSION_LENGTH,
    MAX_FEATURES, MAX_FEATURE_LIST, MAX_FIT_POINTS, MAX_INITIAL_PARAMS,
};

/// The kind of document a text is opened as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DocKind {
    Part,
    Assembly,
}

impl DocKind {
    /// The wire spelling the host passes across the boundary.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Part => "part",
            Self::Assembly => "assembly",
        }
    }
}

/// A document that passed the gate, with what the ladder healed.
#[derive(Clone, Debug, PartialEq)]
pub struct Loaded {
    /// The migrated document, still a `Value`: the gate does not narrow it to
    /// the authored union.
    pub doc: Value,
    /// The ids of the rungs that changed something, in run order.
    pub migrations: Vec<String>,
    /// The migration warnings the TypeScript loader printed, in the same order.
    pub logs: Vec<String>,
    /// Feature entries a lenient load dropped, in log order.
    pub skipped: Vec<SkippedFeature>,
}

/// Run the whole gate for one document kind.
pub fn load(value: Value, kind: DocKind) -> Result<Loaded, LoadRefusal> {
    load_with(value, kind, false)
}

/// Run the gate, dropping feature entries the per-kind feature check refuses
/// before validating the remaining document.
pub fn load_skipping(value: Value, kind: DocKind) -> Result<Loaded, LoadRefusal> {
    load_with(value, kind, true)
}

fn load_with(value: Value, kind: DocKind, skip_unreadable: bool) -> Result<Loaded, LoadRefusal> {
    let mut value = match value {
        Value::Null => Value::Object(Default::default()),
        other => other,
    };
    if !value.is_object() {
        return Err(LoadRefusal::new(
            "document",
            format!("must be a mapping, got {}", checks::kind_of(&value)),
        ));
    }
    let from = doc_version(&value);
    let mut logs = Vec::new();
    let mut migrations = Vec::new();
    // The assembly stamp runs before the ladder so a rung that reads the
    // document kind sees the document's real kind.
    if kind == DocKind::Assembly && rungs::stamp_assembly_kind(&mut value) {
        migrations.push("assembly-kind-stamp".to_string());
        logs.push(
            "docSchema: the assembly document had no kind; stamped kind: assembly".to_string(),
        );
    }
    migrations.extend(rungs::migrate(&mut value, from, &mut logs));
    if kind == DocKind::Part {
        rungs::normalize_part_value(&mut value);
        rungs::sanitize_edit_frames(&mut value);
    }
    // The viewer options are normalised for both kinds: a hand-edited illegal
    // view is repaired here, once, instead of every reader re-deriving it.
    crate::doc::view::normalize_document(&mut value);
    let skipped = if skip_unreadable {
        validate::skip_unreadable_features(&mut value, kind)
    } else {
        Vec::new()
    };
    let validated = match kind {
        DocKind::Part => validate::validate_part(&value),
        DocKind::Assembly => validate::validate_assembly(&value),
    };
    if let Err(mut refusal) = validated {
        // The rungs ran before validation; keep their warnings on the refusal.
        refusal.logs = logs;
        return Err(refusal);
    }
    Ok(Loaded {
        doc: value,
        migrations,
        logs,
        skipped,
    })
}

/// Read a passed assembly document as its typed mirror.
///
/// The gate leaves the document a `Value`, and the assembly engine reads it
/// again as `AssemblyDoc` to build its session: this is the second half of the
/// same boundary, so a document `load` accepted must always be readable here.
/// A refusal (when the two halves have drifted) names the path to the offending
/// field, `features[0].mate`, rather than the whole document.
pub fn read_assembly(value: Value) -> Result<crate::assembly::AssemblyDoc, LoadRefusal> {
    serde_path_to_error::deserialize(value).map_err(|error| {
        let path = error.path().to_string();
        let field = if path.is_empty() {
            "document".to_string()
        } else {
            path
        };
        LoadRefusal::new(
            field,
            format!("the assembly cannot be read: {}", error.into_inner()),
        )
    })
}

/// Run the ladder alone, for a caller that wants the rungs without the gate.
/// This is the TypeScript `migrate(doc, fromVersion)` seam; no every-load
/// cleanup runs, so a current-stamped document can still report what was
/// skipped.
pub fn migrate_only(mut value: Value, from: f64) -> (Value, Vec<String>, Vec<String>) {
    let mut logs = Vec::new();
    let migrations = rungs::migrate(&mut value, from, &mut logs);
    (value, migrations, logs)
}

/// The version a raw document claims. Only a non-negative integer counts; a
/// missing or malformed stamp reads as 0, so the ladder runs every rung and the
/// validator owns the malformed stamp's refusal.
pub fn doc_version(doc: &Value) -> f64 {
    match doc.get("version").and_then(Value::as_f64) {
        Some(version) if version >= 0.0 && version.fract() == 0.0 => version,
        _ => 0.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kinds::AssemblyKind;
    use serde_json::json;

    #[test]
    fn an_empty_document_loads_as_an_empty_part() {
        let loaded = load(Value::Null, DocKind::Part).expect("an empty part loads");
        assert_eq!(loaded.doc, json!({}));
        assert!(loaded.migrations.is_empty());
        assert!(loaded.logs.is_empty());
    }

    #[test]
    fn a_part_view_block_loads_and_is_normalised() {
        let loaded = load(
            json!({
                "version": 10, "kind": "part", "features": [],
                "view": { "shading": false, "edges": false, "zebra": true, "brightness": 99 }
            }),
            DocKind::Part,
        )
        .expect("a hand-edited view is repaired, not refused");
        assert_eq!(
            loaded.doc["view"],
            json!({ "shading": false, "brightness": 4.0 })
        );
    }

    #[test]
    fn a_part_without_a_view_block_is_left_byte_identical() {
        let before = json!({ "version": 10, "kind": "part", "features": [] });
        let loaded = load(before.clone(), DocKind::Part).expect("a document without a view loads");
        assert_eq!(loaded.doc, before);
        assert!(loaded.doc.get("view").is_none());
    }

    #[test]
    fn an_assembly_view_block_loads_and_is_normalised() {
        let loaded = load(
            json!({
                "version": 10, "kind": "assembly", "features": [],
                "view": { "shading": false, "edges": false, "curvature": true }
            }),
            DocKind::Assembly,
        )
        .expect("a hand-edited assembly view is repaired, not refused");
        assert_eq!(loaded.doc["view"], json!({ "shading": false }));
        let doc = read_assembly(loaded.doc).expect("the gate's output is type-readable");
        let view = doc.view.expect("the view survives the typed read");
        assert_eq!(view.shading, Some(false));
        assert_eq!(view.edges, None);
    }

    #[test]
    fn an_assembly_without_a_view_block_is_left_byte_identical() {
        let before = json!({ "version": 10, "kind": "assembly", "features": [] });
        let loaded = load(before.clone(), DocKind::Assembly).expect("the assembly loads");
        assert_eq!(loaded.doc, before);
        assert!(loaded.doc.get("view").is_none());
    }

    #[test]
    fn an_assembly_without_a_kind_stamp_is_stamped_and_reads_as_an_assembly() {
        // The stored document this bug came from starts at `features:`: no
        // `oversolved`, `version` or `kind`. The gate used to accept it and the
        // typed mirror then refused it with "missing field `kind`".
        let loaded =
            load(json!({ "features": [] }), DocKind::Assembly).expect("a kind-less assembly loads");
        assert_eq!(loaded.doc["kind"], json!("assembly"));
        assert_eq!(loaded.migrations, vec!["assembly-kind-stamp".to_string()]);
        assert!(loaded.logs.iter().any(|log| log.contains("kind: assembly")));
        let doc = read_assembly(loaded.doc).expect("the gate's output is type-readable");
        assert_eq!(doc.kind, AssemblyKind::Assembly);
    }

    #[test]
    fn a_present_wrong_kind_still_refuses_by_name() {
        let error = load(json!({ "kind": "part", "features": [] }), DocKind::Assembly)
            .expect_err("a part document does not open as an assembly");
        assert_eq!(error.field, "kind");
    }

    #[test]
    fn a_legacy_hole_sketch_string_loads_as_a_one_item_list() {
        let loaded = load(
            json!({
                "version": 12, "kind": "part", "features": [
                    { "id": "h1", "kind": "hole", "hole": {
                        "sketch": "@sk1", "diameter": 4, "depth_mode": "through_all"
                    } },
                    { "id": "h2", "kind": "hole", "hole": {
                        "sketch": "", "diameter": 4, "depth_mode": "through_all"
                    } }
                ]
            }),
            DocKind::Part,
        )
        .expect("legacy hole sketches load");
        assert_eq!(loaded.doc["features"][0]["hole"]["sketch"], json!(["@sk1"]));
        assert_eq!(loaded.doc["features"][1]["hole"]["sketch"], json!([]));
    }

    #[test]
    fn a_part_document_is_not_stamped_as_an_assembly() {
        let loaded =
            load(json!({ "features": [] }), DocKind::Part).expect("a kind-less part loads");
        assert!(loaded.doc.get("kind").is_none());
        assert!(!loaded
            .migrations
            .contains(&"assembly-kind-stamp".to_string()));
    }

    #[test]
    fn a_dimension_expression_loads_and_empty_or_misplaced_flags_are_refused() {
        let expression = |constraint: serde_json::Value| {
            json!({
                "version": 10, "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch", "plane": "@builtin_plane_front",
                    "entities": [{ "id": "l1", "kind": "line" }],
                    "initial": { "l1": [0, 0, 10, 0] },
                    "constraints": [constraint],
                }],
            })
        };
        let ok = load(
            expression(json!({ "id": "c", "kind": "length", "target": "$l1", "value": "width/2" })),
            DocKind::Part,
        );
        assert!(ok.is_ok(), "a dimension expression is a stored value");

        let empty = load(
            expression(json!({ "id": "c", "kind": "length", "target": "$l1", "value": "  " })),
            DocKind::Part,
        )
        .expect_err("an empty expression is not a value");
        assert_eq!(empty.field, "features[0].constraints[0].value");

        let wrong_kind = load(
            expression(json!({
                "id": "c", "kind": "length", "target": "$l1",
                "value": "width/2", "supplement": true
            })),
            DocKind::Part,
        )
        .expect_err("supplement belongs to an angle");
        assert_eq!(wrong_kind.field, "features[0].constraints[0].supplement");

        let not_true = load(
            json!({
                "version": 10, "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch", "plane": "@builtin_plane_front",
                    "entities": [{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }],
                    "initial": { "l1": [0, 0, 10, 0], "l2": [0, 0, 10, 10] },
                    "constraints": [{
                        "id": "a", "kind": "angle", "a": "$l1", "b": "$l2",
                        "value": "width", "supplement": false
                    }],
                }],
            }),
            DocKind::Part,
        )
        .expect_err("supplement is true or absent");
        assert_eq!(not_true.field, "features[0].constraints[0].supplement");

        let angle = load(
            json!({
                "version": 10, "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch", "plane": "@builtin_plane_front",
                    "entities": [{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }],
                    "initial": { "l1": [0, 0, 10, 0], "l2": [0, 0, 10, 10] },
                    "constraints": [{
                        "id": "a", "kind": "angle", "a": "$l1", "b": "$l2",
                        "value": "width", "supplement": true
                    }],
                }],
            }),
            DocKind::Part,
        );
        assert!(angle.is_ok(), "a supplement angle expression loads");
    }

    #[test]
    fn a_linear_axis_loads_only_as_x_or_y_on_a_diameter() {
        let doc = |constraint: Value| {
            json!({
                "version": 10, "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch", "plane": "@builtin_plane_front",
                    "entities": [{ "id": "c1", "kind": "circle" }, { "id": "l1", "kind": "line" }],
                    "initial": { "c1": [0, 0, 5], "l1": [0, 0, 10, 0] },
                    "constraints": [constraint],
                }],
            })
        };
        let ok = load(
            doc(
                json!({ "id": "d", "kind": "diameter", "target": "$c1", "value": 10, "linear_axis": "x" }),
            ),
            DocKind::Part,
        );
        assert!(ok.is_ok(), "a linear diameter loads");
        let bad = load(
            doc(json!({ "id": "d", "kind": "diameter", "target": "$c1", "value": 10, "linear_axis": "z" })),
            DocKind::Part,
        )
        .expect_err("x or y only");
        assert_eq!(bad.field, "features[0].constraints[0].linear_axis");
        let wrong_kind = load(
            doc(json!({ "id": "l", "kind": "length", "target": "$l1", "value": 10, "linear_axis": "x" })),
            DocKind::Part,
        )
        .expect_err("a diameter's style only");
        assert_eq!(wrong_kind.field, "features[0].constraints[0].linear_axis");
    }

    #[test]
    fn a_fixed_mate_whose_refs_were_never_picked_loads_as_an_incomplete_mate() {
        // The shape `append_mate` writes through `empty_mate_ref()`: a mate
        // added before its picks. It must open (empty strings are valid refs to
        // the schema) and stay a mate row for the tree to mark incomplete.
        let loaded = load(
            json!({
                "features": [
                    {
                        "id": "f1", "kind": "part_instance",
                        "instance": {
                            "handle": "hA", "doc_id": "part-1", "doc_rev": 1,
                            "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
                        }
                    },
                    {
                        "id": "m1", "kind": "mate",
                        "mate": {
                            "kind": "fixed", "label": "Fixed 1",
                            "ref_a": { "part": "", "anchor": "" },
                            "ref_b": { "part": "", "anchor": "" }
                        }
                    }
                ]
            }),
            DocKind::Assembly,
        )
        .expect("an empty mate is a valid, unfinished document");
        let doc = read_assembly(loaded.doc).expect("the gate's output is type-readable");
        let features = doc.features.expect("the features list survives");
        let mate = features[1].mate.as_ref().expect("the mate row survives");
        assert_eq!(mate.ref_a.part, "");
        assert_eq!(mate.ref_a.anchor, "");
        assert_eq!(mate.ref_b.part, "");
        assert_eq!(mate.ref_b.anchor, "");
    }

    // One sliding mate whose two refs carry the given anchor descriptor. The
    // frame anchors the part bundle mints are the shape under test.
    fn frame_anchor_mate(descriptor: serde_json::Value) -> serde_json::Value {
        json!({
            "version": 10, "kind": "assembly",
            "features": [{
                "id": "m1", "kind": "mate",
                "mate": {
                    "kind": "sliding",
                    "ref_a": { "part": "latch", "anchor": "a_frame", "anchor_descriptor": descriptor },
                    "ref_b": { "part": "slider", "anchor": "a_frame", "anchor_descriptor": descriptor }
                }
            }]
        })
    }

    #[test]
    fn a_frame_anchor_descriptor_with_no_creating_feature_loads() {
        // `PART_FRAME_ANCHORS` stamps `created_by: ''`: no feature built the
        // part's own frame, so the empty string is that anchor's creator. A
        // document the drive wrote with a frame mate must open again.
        let loaded = load(
            frame_anchor_mate(json!({
                "geom_hash": "part-frame/right", "kind": "plane",
                "created_by": "", "point": [0, 0, 0]
            })),
            DocKind::Assembly,
        )
        .expect("an empty creator is the vocabulary of a frame anchor");
        let doc = read_assembly(loaded.doc).expect("the gate's output is type-readable");
        let features = doc.features.expect("the features list survives");
        let descriptor = features[0]
            .mate
            .as_ref()
            .expect("the mate row survives")
            .ref_a
            .anchor_descriptor
            .as_ref()
            .expect("the descriptor survives the typed read");
        assert_eq!(descriptor.created_by, "");
        assert_eq!(descriptor.geom_hash, "part-frame/right");
    }

    #[test]
    fn an_anchor_descriptor_without_a_creator_is_refused_by_field() {
        let error = load(
            frame_anchor_mate(json!({
                "geom_hash": "part-frame/right", "kind": "plane", "point": [0, 0, 0]
            })),
            DocKind::Assembly,
        )
        .expect_err("a stored descriptor must spell its creator");
        assert_eq!(
            error.field,
            "features[0].mate.ref_a.anchor_descriptor.created_by"
        );
        assert_eq!(error.message, "must be a string, got a undefined");
    }

    #[test]
    fn a_non_string_anchor_creator_is_refused_by_field() {
        let error = load(
            frame_anchor_mate(json!({
                "geom_hash": "part-frame/right", "kind": "plane",
                "created_by": 3, "point": [0, 0, 0]
            })),
            DocKind::Assembly,
        )
        .expect_err("a creator is a string, empty or not");
        assert_eq!(
            error.field,
            "features[0].mate.ref_a.anchor_descriptor.created_by"
        );
        assert_eq!(error.message, "must be a string, got a number");
    }

    #[test]
    fn an_empty_anchor_geom_hash_is_still_a_refused_id() {
        let error = load(
            frame_anchor_mate(json!({
                "geom_hash": "", "kind": "plane", "created_by": "", "point": [0, 0, 0]
            })),
            DocKind::Assembly,
        )
        .expect_err("a descriptor's geom_hash is a construction token");
        assert_eq!(
            error.field,
            "features[0].mate.ref_a.anchor_descriptor.geom_hash"
        );
        assert_eq!(error.message, "must be a non-empty id string, got a string");
    }

    // A fixed mate on two corner anchors, `ref_b` borrowing a face's axis.
    fn axis_borrowing_mate(axis_descriptor: serde_json::Value) -> serde_json::Value {
        json!({
            "version": 10, "kind": "assembly",
            "features": [{
                "id": "m1", "kind": "mate",
                "mate": {
                    "kind": "fixed",
                    "ref_a": { "part": "latch", "anchor": "v1" },
                    "ref_b": {
                        "part": "slider", "anchor": "v2",
                        "axis_anchor": "f3", "axis_descriptor": axis_descriptor
                    }
                }
            }]
        })
    }

    #[test]
    fn a_mate_ref_round_trips_with_and_without_a_borrowed_axis() {
        let loaded = load(
            axis_borrowing_mate(json!({
                "geom_hash": "face/3", "kind": "plane", "created_by": "pad", "point": [0, 0, 5]
            })),
            DocKind::Assembly,
        )
        .expect("an axis source on the same part loads");
        let doc = read_assembly(loaded.doc).expect("the gate's output is type-readable");
        let mate = doc.features.expect("features")[0]
            .mate
            .clone()
            .expect("mate");
        assert_eq!(mate.ref_a.axis_anchor, None);
        assert_eq!(mate.ref_a.axis_descriptor, None);
        assert_eq!(mate.ref_b.axis_anchor.as_deref(), Some("f3"));
        let descriptor = mate
            .ref_b
            .axis_descriptor
            .as_ref()
            .expect("descriptor kept");
        assert_eq!(descriptor.geom_hash, "face/3");
        let written = serde_json::to_value(&mate).expect("serialise");
        assert!(written["ref_a"].get("axis_anchor").is_none());
        assert_eq!(written["ref_b"]["axis_anchor"], "f3");
        let back: crate::assembly::MateFeatureDef =
            serde_json::from_value(written).expect("read back");
        assert_eq!(back, mate);
    }

    #[test]
    fn a_malformed_axis_descriptor_is_refused_by_field() {
        let error = load(
            axis_borrowing_mate(
                json!({ "geom_hash": "face/3", "kind": "plane", "point": [0, 0, 0] }),
            ),
            DocKind::Assembly,
        )
        .expect_err("the axis descriptor is checked like the anchor's");
        assert_eq!(
            error.field,
            "features[0].mate.ref_b.axis_descriptor.created_by"
        );
    }

    #[test]
    fn a_malformed_version_stamp_runs_the_ladder_from_zero() {
        assert_eq!(doc_version(&json!({ "version": -1 })), 0.0);
        assert_eq!(doc_version(&json!({ "version": 1.5 })), 0.0);
        assert_eq!(doc_version(&json!({ "version": "9" })), 0.0);
        assert_eq!(doc_version(&json!({ "version": 9 })), 9.0);
    }

    #[test]
    fn a_missing_operand_entity_reads_as_undefined() {
        let error = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{ "id": "c1", "kind": "coincident", "a": { "point": "start" }, "b": "@x" }]
                }]
            }),
            DocKind::Part,
        )
        .expect_err("the operand has no entity");
        assert_eq!(error.field, "features[0].constraints[0].a.entity");
        assert_eq!(
            error.message,
            "must be a non-empty id string, got a undefined"
        );
    }

    #[test]
    fn a_refs_record_without_role_reads_as_undefined() {
        let error = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{ "id": "c1", "kind": "ngon", "refs": [{ "ref": "$l1" }] }]
                }]
            }),
            DocKind::Part,
        )
        .expect_err("the refs record has no role");
        assert_eq!(error.field, "features[0].constraints[0].refs[0].role");
        assert_eq!(
            error.message,
            "must be a role name or code, got a undefined"
        );
    }

    #[test]
    fn a_cast_and_dormant_pass_the_projection_rules() {
        let loaded = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{
                        "id": "proj_face", "kind": "projection", "source": "?8;@u|e_abc:flatface",
                        "members": { "u|e_abc": "proj_face.eabc" },
                        "cast": { "u|e_abc": { "kind": "line", "params": [0, 0, 10, 0] } },
                        "dormant": true
                    }]
                }]
            }),
            DocKind::Part,
        )
        .expect("a cast and the dormant flag are valid on a face projection");
        let constraint = &loaded.doc["features"][0]["constraints"][0];
        assert_eq!(
            constraint["cast"]["u|e_abc"]["params"],
            json!([0, 0, 10, 0])
        );
        assert_eq!(constraint["dormant"], json!(true));
    }

    #[test]
    fn a_cast_token_outside_members_is_refused_by_field() {
        let error = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{
                        "id": "proj_face", "kind": "projection", "source": "?8;@u|e_abc:flatface",
                        "members": { "u|e_abc": "proj_face.eabc" },
                        "cast": { "u|e_other": { "kind": "line", "params": [0, 0, 10, 0] } }
                    }]
                }]
            }),
            DocKind::Part,
        )
        .expect_err("a cast key must name a member token");
        assert_eq!(
            error.field,
            "features[0].constraints[0].cast[\"u|e_other\"]"
        );
        assert!(error.message.contains("members"), "{}", error.message);
    }

    #[test]
    fn a_valid_edit_frame_round_trips() {
        let loaded = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "edit_frame": {
                        "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1],
                        "origin": [1, 2, 3]
                    }
                }]
            }),
            DocKind::Part,
        )
        .expect("a solved frame is a valid edit hint");
        assert_eq!(
            loaded.doc["features"][0]["edit_frame"],
            json!({
                "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1],
                "origin": [1, 2, 3]
            })
        );
    }

    #[test]
    fn a_malformed_edit_frame_is_dropped_without_refusing() {
        for frame in [
            // Wrong arity.
            json!({ "rotation": [1, 0, 0], "origin": [0, 0, 0] }),
            json!({ "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "origin": [0, 0] }),
            json!({ "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1, 0], "origin": [0, 0, 0] }),
            // A non-finite number crosses JSON as null.
            json!({ "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "origin": [0, null, 0] }),
            // Not a rotation: a zero matrix and a reflection.
            json!({ "rotation": [0, 0, 0, 0, 0, 0, 0, 0, 0], "origin": [0, 0, 0] }),
            json!({ "rotation": [-1, 0, 0, 0, 1, 0, 0, 0, 1], "origin": [0, 0, 0] }),
        ] {
            let loaded = load(
                json!({
                    "version": 10,
                    "kind": "part",
                    "features": [{ "id": "sk1", "kind": "sketch", "edit_frame": frame }]
                }),
                DocKind::Part,
            )
            .expect("a bad hint is dropped, never a refusal");
            assert!(
                loaded.doc["features"][0].get("edit_frame").is_none(),
                "a malformed edit_frame survived: {}",
                loaded.doc["features"][0]
            );
        }
    }

    #[test]
    fn a_sketch_frame_rule_round_trips_and_refuses_an_unknown_value() {
        let loaded = load(
            json!({
                "version": 12,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "plane": "?face",
                    "frame_rule": "legacy"
                }]
            }),
            DocKind::Part,
        )
        .expect("a legacy frame stamp is valid");
        assert_eq!(loaded.doc["features"][0]["frame_rule"], json!("legacy"));

        let error = load(
            json!({
                "version": 12,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "plane": "?face",
                    "frame_rule": "sideways"
                }]
            }),
            DocKind::Part,
        )
        .expect_err("an unknown frame rule is refused");
        assert_eq!(error.field, "features[0].frame_rule");
    }

    #[test]
    fn an_old_flat_plane_definition_keeps_the_frame_rule_beside_its_definition() {
        let loaded = load(
            json!({
                "version": 1,
                "kind": "part",
                "features": [{
                    "id": "pl1", "kind": "plane",
                    "mode": "on_face", "face": "?face"
                }]
            }),
            DocKind::Part,
        )
        .expect("the old flat plane definition migrates");
        let feature = &loaded.doc["features"][0];
        assert_eq!(feature["frame_rule"], json!("legacy"));
        assert_eq!(feature["definition"]["mode"], json!("on_face"));
        assert_eq!(feature["definition"]["face"], json!("?face"));
        assert!(feature["definition"].get("frame_rule").is_none());
    }

    #[test]
    fn an_edit_frame_on_a_non_sketch_is_dropped() {
        let loaded = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "ex1", "kind": "extrude",
                    "extrude": { "distance": 5 },
                    "edit_frame": { "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "origin": [0, 0, 0] }
                }]
            }),
            DocKind::Part,
        )
        .expect("the row is readable without the stray hint");
        assert!(loaded.doc["features"][0].get("edit_frame").is_none());
    }

    #[test]
    fn a_non_finite_cast_param_is_refused_by_field() {
        let error = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{
                        "id": "proj_face", "kind": "projection", "source": "?8;@u|e_abc:flatface",
                        "members": { "u|e_abc": "proj_face.eabc" },
                        "cast": { "u|e_abc": { "kind": "line", "params": [0, null] } }
                    }]
                }]
            }),
            DocKind::Part,
        )
        .expect_err("a cast param must be a finite number");
        assert_eq!(
            error.field,
            "features[0].constraints[0].cast[\"u|e_abc\"].params[1]"
        );
    }

    #[test]
    fn a_cast_without_members_is_refused_by_field() {
        let error = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{
                        "id": "proj_c", "kind": "projection", "source": "?8;@u|e_abc:flatface",
                        "cast": { "u|e_abc": { "kind": "line", "params": [0, 0, 1, 0] } }
                    }]
                }]
            }),
            DocKind::Part,
        )
        .expect_err("a cast needs the face member map");
        assert_eq!(error.field, "features[0].constraints[0].cast");
    }

    #[test]
    fn a_dormant_flag_is_projection_only_and_true_only() {
        let on_other = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{ "id": "c1", "kind": "horizontal", "target": "$l1", "dormant": true }]
                }]
            }),
            DocKind::Part,
        )
        .expect_err("dormant is a projection-only flag");
        assert_eq!(on_other.field, "features[0].constraints[0].dormant");

        let false_flag = load(
            json!({
                "version": 10,
                "kind": "part",
                "features": [{
                    "id": "sk1", "kind": "sketch",
                    "constraints": [{ "id": "p1", "kind": "projection", "target": "$l1", "source": "?edge", "dormant": false }]
                }]
            }),
            DocKind::Part,
        )
        .expect_err("dormant is a true literal");
        assert_eq!(false_flag.field, "features[0].constraints[0].dormant");
    }

    #[test]
    fn a_style_finish_loads_for_each_kind_and_refuses_a_bad_shape_by_field() {
        let style = |finish: Value| {
            json!({
                "version": 12,
                "kind": "part",
                "features": [],
                "part_style": { "body_1": { "color": "#112233", "finish": finish } }
            })
        };
        for valid in [
            json!({ "kind": "textured" }),
            json!({ "kind": "fdm", "up": "x" }),
            json!({ "kind": "fdm", "up": "y" }),
            json!({ "kind": "fdm", "up": "z" }),
        ] {
            load(style(valid.clone()), DocKind::Part)
                .unwrap_or_else(|error| panic!("{valid} did not load: {error:?}"));
        }
        for (bad, field) in [
            (json!({ "kind": "chrome" }), "part_style.body_1.finish.kind"),
            (json!({ "kind": "fdm" }), "part_style.body_1.finish.up"),
            (
                json!({ "kind": "fdm", "up": "w" }),
                "part_style.body_1.finish.up",
            ),
            (
                json!({ "kind": "textured", "up": "z" }),
                "part_style.body_1.finish.up",
            ),
            (json!("textured"), "part_style.body_1.finish"),
        ] {
            let error =
                load(style(bad.clone()), DocKind::Part).expect_err("a bad finish is a load error");
            assert_eq!(error.field, field, "{bad}: {}", error.message);
        }

        let no_finish = json!({
            "version": 12,
            "kind": "part",
            "features": [],
            "part_style": { "body_1": { "color": "#112233" } }
        });
        load(no_finish, DocKind::Part).expect("a doc without finish still loads");
    }

    #[test]
    fn a_non_migratable_document_skips_the_guarded_rungs() {
        // A bad `transform` row makes the whole document un-migratable, exactly
        // as the old `migratablePartDoc` gate did; the pattern, flat-param and
        // feature-ref folds must not run on the sound rows beside it.
        let bad = json!({
            "features": [
                { "id": "a1", "kind": "pattern", "pattern": { "source_feature": "@ex1" } },
                { "id": "ex1", "kind": "extrude", "distance": 5, "extrude": { "sketch": "$sk1" } },
                { "id": "sk1", "kind": "sketch" },
                { "id": "t1", "kind": "transform", "transform": "not-a-record" }
            ]
        });
        let (_, migrations, _) = migrate_only(bad, 0.0);
        assert_eq!(migrations, Vec::<String>::new());
    }

    #[test]
    fn a_lenient_part_load_skips_unreadable_features() {
        let doc = json!({
            "version": 12, "kind": "part",
            "features": [
                { "id": "p1", "kind": "plane" },
                { "id": "ex1", "kind": "extrude", "extrude": { "sketch": "@sk1", "distance": true } },
                { "id": "x1", "kind": "future_thing" }
            ]
        });
        let strict = load(doc.clone(), DocKind::Part).expect_err("the strict load refuses");
        assert_eq!(strict.field, "features[1].extrude.distance");
        let loaded = load_skipping(doc, DocKind::Part).expect("the lenient load opens");
        let features = loaded.doc["features"].as_array().expect("a feature list");
        // The unknown kind stays, as forward tolerance accepts it on a strict
        // load too; only the feature the per-kind check refuses is skipped.
        assert_eq!(features.len(), 2);
        assert_eq!(features[0]["id"], json!("p1"));
        assert_eq!(features[1]["id"], json!("x1"));
        assert_eq!(loaded.skipped.len(), 1);
        assert_eq!(loaded.skipped[0].name, "extrude 1");
        assert_eq!(loaded.skipped[0].kind.as_deref(), Some("extrude"));
        assert!(loaded.skipped[0].reason.contains("distance"));
    }

    #[test]
    fn a_lenient_assembly_load_skips_an_unknown_feature_kind() {
        let doc = json!({
            "version": 12, "kind": "assembly",
            "features": [
                { "id": "AssemblyOrigin", "kind": "origin" },
                { "id": "x1", "kind": "future_thing" }
            ]
        });
        let strict = load(doc.clone(), DocKind::Assembly).expect_err("the unknown kind refuses");
        assert_eq!(strict.field, "features[1].kind");
        let loaded = load_skipping(doc, DocKind::Assembly).expect("the lenient load opens");
        let features = loaded.doc["features"].as_array().expect("a feature list");
        assert_eq!(features.len(), 1);
        assert_eq!(loaded.skipped.len(), 1);
        assert_eq!(loaded.skipped[0].name, "future thing 1");
        assert_eq!(loaded.skipped[0].kind.as_deref(), Some("future_thing"));
        assert!(loaded.skipped[0].reason.contains("must be one of"));
        let typed = read_assembly(loaded.doc).expect("the lenient document is type-readable");
        assert_eq!(typed.features.expect("features").len(), 1);
    }

    #[test]
    fn the_guarded_rungs_run_once_the_document_is_migratable() {
        let sound = json!({
            "features": [
                { "id": "a1", "kind": "pattern", "pattern": { "source_feature": "@ex1" } },
                { "id": "ex1", "kind": "extrude", "distance": 5, "extrude": { "sketch": "$sk1" } },
                { "id": "sk1", "kind": "sketch" }
            ]
        });
        let (_, migrations, _) = migrate_only(sound, 0.0);
        for rung in [
            "pattern-source-features",
            "canonical-feature-params",
            "feature-refs-absolute",
        ] {
            assert!(migrations.iter().any(|id| id == rung), "{rung} did not run");
        }
    }
}

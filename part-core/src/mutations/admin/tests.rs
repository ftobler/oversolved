use super::*;
use crate::mutations::PartMutation;
use crate::mutations::{apply_json, feature_label, parse_mutation};
use serde_json::json;

fn doc(value: Value) -> Value {
    value
}

fn features(doc: &Value) -> &[Value] {
    features_of(doc).map(Vec::as_slice).unwrap_or(&[])
}

#[test]
fn a_sketch_adds_with_its_optional_label_and_plane() {
    let mut doc = doc(json!({ "version": 10, "kind": "part", "features": [] }));
    add_sketch(&mut doc, "s1", Some("Base"), Some("@builtin_plane_top"));
    let feature = &features(&doc)[0];
    assert_eq!(feature_kind(feature), Some("sketch"));
    assert_eq!(feature_label(feature), Some("Base"));
    assert_eq!(feature["plane"], json!("@builtin_plane_top"));
    // A new row has never had a frame, so it cannot carry a stale one.
    assert!(feature.get("edit_frame").is_none());
}

#[test]
fn the_first_bound_sketch_hides_the_planes_once() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [
            { "id": "Origin", "kind": "origin" },
            { "id": "Top", "kind": "plane" },
            { "id": "Front", "kind": "plane" },
            { "id": "Right", "kind": "plane" }
        ]
    }));
    add_sketch(&mut doc, "s1", None, Some("@builtin_plane_top"));
    assert_eq!(features(&doc)[1]["visible"], json!(false));
    // Showing them again is the user's decision, and a second bind leaves it.
    for feature in features_mut(&mut doc).expect("features") {
        if is_plane_visibility_target(feature) {
            set_flag(feature, "visible", None);
        }
    }
    add_sketch(&mut doc, "s2", None, Some("@builtin_plane_front"));
    assert!(features(&doc)[1].get("visible").is_none());
}

#[test]
fn a_plane_repick_clears_the_stored_edit_frame() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [{
            "id": "s1", "kind": "sketch",
            "label": "Outline", "plane": "@builtin_plane_front",
            "initial": { "l1": [0, 0, 10, 0] },
            "edit_frame": { "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "origin": [1, 2, 3] },
            "frame_rule": "legacy"
        }]
    }));
    set_feature_plane(&mut doc, "s1", "@builtin_plane_top");
    let feature = &features(&doc)[0];
    assert_eq!(feature["plane"], json!("@builtin_plane_top"));
    assert!(feature.get("edit_frame").is_none());
    assert!(feature.get("frame_rule").is_none());
    // The rest of the row is left alone.
    assert_eq!(feature["label"], json!("Outline"));
    assert_eq!(feature["initial"], json!({ "l1": [0, 0, 10, 0] }));
}

/// The drive, the MCP server and a YAML script reach the plane through the
/// mutation reducer, not the admin function directly: the same clear must hold
/// on that path.
#[test]
fn a_reducer_plane_repick_clears_the_stored_edit_frame() {
    let doc = json!({
        "version": 10, "kind": "part",
        "features": [{
            "id": "s1", "kind": "sketch", "plane": "@builtin_plane_front",
            "edit_frame": { "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1], "origin": [1, 2, 3] },
            "frame_rule": "legacy"
        }]
    });
    let applied = apply_json(
        &doc.to_string(),
        r#"{"type":"set_feature_plane","featureId":"s1","plane":"@builtin_plane_top"}"#,
        "{}",
    )
    .expect("the plane repick applies");
    let value: Value = serde_json::from_str(&applied).expect("valid JSON");
    assert_eq!(value["features"][0]["plane"], json!("@builtin_plane_top"));
    assert!(value["features"][0].get("edit_frame").is_none());
    assert!(value["features"][0].get("frame_rule").is_none());
}

#[test]
fn a_builtin_id_cannot_be_deleted_or_suppressed() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "Top", "kind": "plane" }, { "id": "s1", "kind": "sketch" }]
    }));
    delete_feature(&mut doc, "Top");
    set_feature_suppression(&mut doc, "Top", true);
    assert_eq!(features(&doc).len(), 2);
    assert!(!suppressed(&features(&doc)[0]));
    delete_feature(&mut doc, "s1");
    assert_eq!(features(&doc).len(), 1);
}

#[test]
fn showing_a_consumed_sketch_spends_the_one_shot_hide() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "s1", "kind": "sketch" }, { "id": "x1", "kind": "extrude", "extrude": { "sketch": "$s1" } }]
    }));
    let ctx = PartContext {
        consumed_sketch_ids: vec!["s1".to_string()],
        visible_feature_ids: vec!["x1".to_string()],
        ..PartContext::default()
    };
    set_feature_visibility(&mut doc, "s1", true, &ctx).expect("a sketch may be shown");
    assert_eq!(features(&doc)[0]["auto_hidden"], json!(true));
}

#[test]
fn a_toggle_reads_the_derived_visibility_not_the_flag() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [
            { "id": "s1", "kind": "sketch" },
            { "id": "h1", "kind": "helix", "helix": { "radius": 1, "pitch": 1, "turns": 2 } }
        ]
    }));
    // Both are consumed and therefore hidden on screen even though neither
    // carries a flag; the toggle must show them, not hide them again.
    let ctx = PartContext {
        consumed_sketch_ids: vec!["s1".to_string(), "h1".to_string()],
        visible_feature_ids: Vec::new(),
        ..PartContext::default()
    };
    toggle_sketch_plane_visibility(&mut doc, &ctx);
    assert!(features(&doc)[0].get("visible").is_none());
    assert_eq!(features(&doc)[0]["auto_hidden"], json!(true));
}

#[test]
fn a_visibility_write_is_refused_on_a_kind_with_no_overlay() {
    for kind in ["extrude", "sweep", "variable", "import_step", "fillet"] {
        let mut doc = doc(json!({
            "version": 10, "kind": "part",
            "features": [
                { "id": "f1", "kind": kind },
                { "id": "s1", "kind": "sketch" }
            ]
        }));
        let before = doc.clone();
        let error = set_feature_visibility(&mut doc, "f1", false, &PartContext::default())
            .expect_err("a kind with no overlay has nothing to show or hide");
        assert_eq!(error.code.as_str(), "refused", "{kind}");
        assert!(
            error
                .message
                .starts_with("Only a sketch, helix, plane or the origin"),
            "{kind}: {}",
            error.message
        );
        assert_eq!(doc, before, "{kind} must stay unchanged");
    }
}

#[test]
fn a_visibility_write_is_allowed_on_reference_geometry_and_the_origin() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [
            { "id": "Origin", "kind": "origin" },
            { "id": "Top", "kind": "plane" },
            { "id": "pl1", "kind": "plane", "definition": { "mode": "offset" } },
            { "id": "s1", "kind": "sketch" },
            { "id": "h1", "kind": "helix", "helix": {} }
        ]
    }));
    for id in ["Origin", "Top", "pl1", "s1", "h1"] {
        set_feature_visibility(&mut doc, id, false, &PartContext::default())
            .unwrap_or_else(|refusal| panic!("{id}: {}", refusal.message));
    }
    for feature in features(&doc) {
        assert_eq!(feature["visible"], json!(false), "{}", feature["id"]);
    }
    // A missing feature keeps the applier's silent no-op.
    set_feature_visibility(&mut doc, "nope", false, &PartContext::default())
        .expect("a missing feature is a no-op, not a refusal");
}

#[test]
fn a_reorder_anchor_lands_above_or_below_its_feature() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [
            { "id": "Origin", "kind": "origin" },
            { "id": "Top", "kind": "plane" },
            { "id": "Front", "kind": "plane" },
            { "id": "Right", "kind": "plane" },
            { "id": "a", "kind": "sketch" },
            { "id": "b", "kind": "sketch" }
        ]
    }));
    reorder_features(&mut doc, "b", None, Some("a"), None).expect("the move is free");
    let ids: Vec<&str> = features(&doc).iter().filter_map(feature_id).collect();
    assert_eq!(ids, ["Origin", "Top", "Front", "Right", "b", "a"]);
    reorder_features(&mut doc, "b", None, None, Some("a")).expect("the move is free");
    let ids: Vec<&str> = features(&doc).iter().filter_map(feature_id).collect();
    assert_eq!(ids, ["Origin", "Top", "Front", "Right", "a", "b"]);
}

#[test]
fn a_user_feature_cannot_be_placed_before_the_builtins() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [
            { "id": "Origin", "kind": "origin" },
            { "id": "Top", "kind": "plane" },
            { "id": "Front", "kind": "plane" },
            { "id": "Right", "kind": "plane" },
            { "id": "a", "kind": "sketch" },
            { "id": "b", "kind": "sketch" }
        ]
    }));
    reorder_features(&mut doc, "b", Some(0), None, None).expect("the move clamps");
    assert_eq!(feature_id(&features(&doc)[4]), Some("b"));
}

#[test]
fn a_reorder_past_the_end_lands_at_the_end_like_splice() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "s1", "kind": "sketch" }, { "id": "s2", "kind": "sketch" }]
    }));
    reorder_features(&mut doc, "s2", Some(0), None, None).expect("the move clamps");
    let ids: Vec<&str> = features(&doc).iter().filter_map(feature_id).collect();
    assert_eq!(ids, ["s1", "s2"]);
}

#[test]
fn a_move_that_inverts_a_projection_is_refused_with_the_pair() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [
            { "id": "Origin", "kind": "origin" },
            { "id": "Top", "kind": "plane" },
            { "id": "Front", "kind": "plane" },
            { "id": "Right", "kind": "plane" },
            { "id": "s1", "kind": "sketch", "entities": [{ "id": "l1", "kind": "line" }] },
            { "id": "s2", "kind": "sketch", "constraints": [
                { "id": "p1", "kind": "projection", "target": "$l1", "source": "@s1/l1" }
            ] }
        ]
    }));
    let error = reorder_features(&mut doc, "s2", None, Some("s1"), None)
        .expect_err("the consumer cannot go above its source");
    assert_eq!(
        error.message,
        "cannot move sketch 2 above sketch 1: sketch 2 projects line 1 \
             (a sketch can only project earlier sketches)"
    );
}

#[test]
fn a_plane_definition_field_is_stored_rounded() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "p1", "kind": "plane", "definition": { "mode": "offset" } }]
    }));
    set_plane_definition_field(&mut doc, "p1", "offset", &json!(1.23456789))
        .expect("a finite number stores");
    assert_eq!(features(&doc)[0]["definition"]["offset"], json!(1.234568));
    assert_eq!(features(&doc)[0]["definition"]["mode"], json!("offset"));
}

#[test]
fn a_plane_definition_edit_drops_a_legacy_frame_stamp() {
    let mut doc = doc(json!({
        "version": 12, "kind": "part",
        "features": [{
            "id": "p1", "kind": "plane",
            "definition": { "mode": "on_face", "face": "?face" },
            "frame_rule": "legacy"
        }]
    }));
    set_plane_definition_field(&mut doc, "p1", "face", &json!("?other_face"))
        .expect("a plane definition field stores");
    let feature = &features(&doc)[0];
    assert_eq!(feature["definition"]["face"], json!("?other_face"));
    assert!(feature.get("frame_rule").is_none());
}

#[test]
fn a_pick_list_reorder_normalizes_a_bare_sketch_ref_first() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "e1", "kind": "extrude", "extrude": { "sketch": "$s1" } }]
    }));
    // The move is out of range; the normalization it performs first stays,
    // exactly as the TypeScript helper leaves it.
    reorder_pick_field(&mut doc, "e1", "sketch", 2, 0);
    assert_eq!(features(&doc)[0]["extrude"]["sketch"], json!(["$s1"]));
}

#[test]
fn clearing_an_unknown_pick_field_writes_nothing() {
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "f1", "kind": "fillet", "fillet": { "edges": ["@e1"], "radius": 1 } }]
    }));
    clear_pick_field(&mut doc, "f1", "bogus");
    clear_pick_field(&mut doc, "f1", "edges");
    assert_eq!(features(&doc)[0]["fillet"]["edges"], json!([]));
}

#[test]
fn length_unit_mm_is_the_absence_of_the_key() {
    let mut doc =
        doc(json!({ "version": 10, "kind": "part", "features": [], "length_unit": "inch" }));
    set_length_unit(&mut doc, LengthUnit::Mm);
    assert!(doc.get("length_unit").is_none());
    set_length_unit(&mut doc, LengthUnit::Inch);
    assert_eq!(doc["length_unit"], json!("inch"));
}

#[test]
fn the_boundary_reads_the_typescript_payload_spelling() {
    let mutation =
        parse_mutation(r#"{"type":"set_part_transparency","bodyId":"body_1","transparency":0.25}"#)
            .expect("the payload reads");
    assert_eq!(
        mutation,
        PartMutation::SetPartTransparency {
            body_id: "body_1".to_string(),
            transparency: crate::mutations::NullableNumber(Some(0.25))
        }
    );
    let applied = apply_json(
        r#"{"version":10,"kind":"part","features":[]}"#,
        r#"{"type":"set_part_transparency","bodyId":"body_1","transparency":0.25}"#,
        "{}",
    )
    .expect("the mutation applies");
    let value: Value = serde_json::from_str(&applied).expect("valid JSON");
    assert_eq!(value["part_style"]["body_1"]["transparency"], json!(0.25));
}

#[test]
fn a_refused_reorder_reports_the_refusal_as_json() {
    let doc = json!({
        "version": 10, "kind": "part",
        "features": [
            { "id": "Origin", "kind": "origin" },
            { "id": "Top", "kind": "plane" },
            { "id": "Front", "kind": "plane" },
            { "id": "Right", "kind": "plane" },
            { "id": "s1", "kind": "sketch", "entities": [{ "id": "l1", "kind": "line" }] },
            { "id": "s2", "kind": "sketch", "constraints": [
                { "id": "p1", "kind": "projection", "target": "$l1", "source": "@s1/l1" }
            ] }
        ]
    });
    let failure = apply_json(
        &doc.to_string(),
        r#"{"type":"reorder_features","featureId":"s2","before":"s1"}"#,
        "{}",
    )
    .expect_err("the move is refused");
    let report: Value = serde_json::from_str(&failure).expect("the refusal is JSON");
    assert_eq!(report["ok"], json!(false));
    assert_eq!(report["code"], json!("refused"));
    assert!(report["message"]
        .as_str()
        .is_some_and(|message| message.starts_with("cannot move sketch 2 above sketch 1")));
}

#[test]
fn a_legacy_mirror_source_is_seeded_into_its_list() {
    // `ensurePatternSources` reads the retired singular spelling for a mirror
    // too, not only for the pattern kinds.
    let mut doc = doc(json!({
        "version": 10, "kind": "part",
        "features": [{ "id": "m1", "kind": "mirror", "mirror": {
            "plane": "@builtin_plane_front", "source_feature": "@ex1"
        } }]
    }));
    reorder_pick_field(&mut doc, "m1", "source_features", 0, 0);
    assert_eq!(
        features(&doc)[0]["mirror"]["source_features"],
        json!(["@ex1"])
    );
    assert!(features(&doc)[0]["mirror"].get("source_feature").is_none());
}

#[test]
fn a_non_object_plane_definition_is_coerced_to_an_empty_one() {
    let mut doc = doc(json!({ "version": 10, "kind": "part", "features": [] }));
    add_plane(
        &mut doc,
        "p1",
        None,
        Some(Value::String("oops".to_string())),
        None,
    )
    .expect("the add applies");
    assert_eq!(features(&doc)[0]["definition"], json!({}));
}

#[test]
fn a_falsy_plane_definition_takes_the_fresh_plane_default() {
    // The TypeScript applier's `definition ? spread : default` picks the default
    // for a falsy value; `0`, `false` and `""` are all falsy.
    for value in [
        Value::Number(serde_json::Number::from(0)),
        Value::Bool(false),
        Value::String(String::new()),
        Value::Null,
    ] {
        let mut doc = doc(json!({ "version": 10, "kind": "part", "features": [] }));
        add_plane(&mut doc, "p1", None, Some(value), None).expect("the add applies");
        assert_eq!(
            features(&doc)[0]["definition"],
            json!({ "mode": "offset", "plane": "@builtin_plane_front" })
        );
    }
}

use serde_json::{json, Value};

use crate::mutations::{apply_json, parse_mutation, PartContext};

fn base() -> Value {
    json!({ "version": 10, "kind": "part", "features": [] })
}

/// Apply one payload through the typed boundary, as the host does.
fn run(doc: &mut Value, mutation: Value) {
    let parsed = parse_mutation(&mutation.to_string()).expect("the payload parses");
    parsed
        .apply(doc, &PartContext::default())
        .expect("the reducer applies");
}

fn last(doc: &Value) -> &Value {
    doc["features"]
        .as_array()
        .and_then(|f| f.last())
        .expect("a feature")
}

#[test]
fn an_extrude_add_rounds_its_distance_and_keeps_absent_keys_absent() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_extrude", "featureId": "e1", "sketchQuery": "@s1", "distance": 10.12345678 }),
    );
    assert_eq!(
        last(&doc),
        &json!({
            "id": "e1", "kind": "extrude", "label": "Extrude",
            "extrude": { "sketch": ["@s1"], "distance": 10.123457, "direction": "normal" }
        })
    );
}

#[test]
fn an_extrude_add_without_a_distance_is_a_no_op_unless_through_all() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_extrude", "featureId": "e1", "sketchQuery": "@s1" }),
    );
    assert_eq!(doc["features"], json!([]));
    run(
        &mut doc,
        json!({ "type": "add_extrude", "featureId": "e1", "sketchQuery": "@s1",
                "distance": 5, "termination": "through_all" }),
    );
    assert_eq!(last(&doc)["extrude"].get("distance"), None);
    assert_eq!(last(&doc)["extrude"]["termination"], json!("through_all"));
}

#[test]
fn leaving_through_all_reseeds_the_distance_and_settles_a_legacy_depth() {
    let mut doc = json!({ "features": [
        { "id": "e1", "kind": "extrude", "extrude": { "termination": "through_all", "depth": 7, "taper": 3 } }
    ] });
    run(
        &mut doc,
        json!({ "type": "set_extrude_field", "featureId": "e1", "field": "termination", "value": "blind" }),
    );
    assert_eq!(
        doc["features"][0]["extrude"],
        json!({ "termination": "blind", "distance": 7, "taper": 3 })
    );
    run(
        &mut doc,
        json!({ "type": "set_extrude_field", "featureId": "e1", "field": "termination", "value": "up_to" }),
    );
    assert_eq!(
        doc["features"][0]["extrude"],
        json!({ "termination": "up_to", "distance": 7 })
    );
}

#[test]
fn a_null_setter_value_and_an_absent_one_both_clear() {
    for value in [Some(Value::Null), None] {
        let mut doc = json!({ "features": [{ "id": "f1", "kind": "fillet", "fillet": { "edges": [], "radius": 2 } }] });
        let mut payload =
            json!({ "type": "set_fillet_field", "featureId": "f1", "field": "radius" });
        if let Some(value) = value {
            payload["value"] = value;
        }
        run(&mut doc, payload);
        assert_eq!(doc["features"][0]["fillet"], json!({ "edges": [] }));
    }
}

#[test]
fn ref_list_removes_leave_a_scalar_spelling_alone_when_out_of_range() {
    let mut doc =
        json!({ "features": [{ "id": "e1", "kind": "extrude", "extrude": { "sketch": "@s1" } }] });
    run(
        &mut doc,
        json!({ "type": "remove_extrude_profile", "featureId": "e1", "index": 3 }),
    );
    assert_eq!(doc["features"][0]["extrude"]["sketch"], json!("@s1"));
    run(
        &mut doc,
        json!({ "type": "remove_extrude_profile", "featureId": "e1", "index": 0.5 }),
    );
    assert_eq!(doc["features"][0]["extrude"]["sketch"], json!("@s1"));
    run(
        &mut doc,
        json!({ "type": "add_extrude_profile", "featureId": "e1", "sketchQuery": "@s2" }),
    );
    assert_eq!(
        doc["features"][0]["extrude"]["sketch"],
        json!(["@s1", "@s2"])
    );
    run(
        &mut doc,
        json!({ "type": "remove_extrude_profile", "featureId": "e1", "index": 0 }),
    );
    assert_eq!(doc["features"][0]["extrude"]["sketch"], json!(["@s2"]));
}

#[test]
fn a_union_boolean_takes_its_first_pick_as_the_base_and_promotes_on_remove() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_boolean", "featureId": "b1" }),
    );
    for tool in ["@a", "@b", "@c"] {
        run(
            &mut doc,
            json!({ "type": "add_boolean_tool", "featureId": "b1", "tool": tool }),
        );
    }
    assert_eq!(last(&doc)["boolean"]["target"], json!("@a"));
    assert_eq!(last(&doc)["boolean"]["tools"], json!(["@b", "@c"]));
    run(
        &mut doc,
        json!({ "type": "remove_boolean_tool", "featureId": "b1", "tool": "@a" }),
    );
    assert_eq!(last(&doc)["boolean"]["target"], json!("@b"));
    assert_eq!(last(&doc)["boolean"]["tools"], json!(["@c"]));
}

#[test]
fn a_shell_add_refuses_a_thickness_that_rounds_to_zero() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_shell", "featureId": "s1", "thickness": 0.0000001 }),
    );
    assert_eq!(doc["features"], json!([]));
    run(
        &mut doc,
        json!({ "type": "add_shell", "featureId": "s1", "thickness": 2, "join": "arc" }),
    );
    assert_eq!(
        last(&doc)["shell"],
        json!({ "faces": [], "thickness": 2, "direction": "inward", "join": "arc" })
    );
    run(
        &mut doc,
        json!({ "type": "set_shell_field", "featureId": "s1", "field": "join", "value": "sharp" }),
    );
    assert_eq!(last(&doc)["shell"].get("join"), None);
}

#[test]
fn a_linear_pattern_seeds_its_counts_but_not_a_cleared_one() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_linear_pattern", "featureId": "p1", "pitch": "" }),
    );
    assert_eq!(
        last(&doc)["linear_pattern"],
        json!({ "subject": "body", "operation": "add", "count": 2 })
    );
    run(
        &mut doc,
        json!({ "type": "add_linear_pattern", "featureId": "p2", "second_direction": true,
                "skip": "3, 1, 2:-1, 1:0", "subject": "feature", "source_feature": "@x" }),
    );
    assert_eq!(
        last(&doc)["linear_pattern"],
        json!({ "subject": "feature", "source_features": ["@x"], "second_direction": true,
                "skip": [1, [2, -1], 3], "count": 2, "pitch": 20, "count_2": 2, "pitch_2": 20 })
    );
}

#[test]
fn a_pattern_add_refuses_an_over_cap_grid_and_a_bad_skip() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_linear_pattern", "featureId": "p1", "second_direction": true,
                "count": 1000, "count_2": 1000 }),
    );
    run(
        &mut doc,
        json!({ "type": "add_linear_pattern", "featureId": "p1", "skip": "3-5" }),
    );
    run(
        &mut doc,
        json!({ "type": "add_circular_pattern", "featureId": "p1", "skip": "2:1" }),
    );
    run(
        &mut doc,
        json!({ "type": "add_linear_pattern", "featureId": "p1", "count": "2.5" }),
    );
    // NEL is whitespace to Rust but not to JavaScript's `\s`, so "1<NEL>2" is
    // one bad token, as the TypeScript parser read it.
    run(
        &mut doc,
        json!({ "type": "add_linear_pattern", "featureId": "p1", "skip": "1\u{85}2" }),
    );
    assert_eq!(doc["features"], json!([]));
}

#[test]
fn the_pattern_alias_lands_the_split_row() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_pattern", "featureId": "p1", "mode": "rectangular", "count_x": 3 }),
    );
    assert_eq!(last(&doc)["kind"], json!("linear_pattern"));
    assert_eq!(last(&doc)["label"], json!("Pattern"));
    assert_eq!(
        last(&doc)["linear_pattern"],
        json!({ "subject": "body", "operation": "add", "second_direction": true,
                "count": 3, "pitch": 20, "count_2": 2, "pitch_2": 20 })
    );
}

#[test]
fn a_source_chip_on_a_non_pattern_is_refused_by_name() {
    let mut doc = json!({ "features": [{ "id": "e1", "kind": "extrude", "extrude": {} }] });
    let parsed = parse_mutation(
        &json!({ "type": "add_pattern_source", "featureId": "e1", "sourceFeature": "@x" })
            .to_string(),
    )
    .expect("parses");
    let refusal = parsed
        .apply(&mut doc, &PartContext::default())
        .expect_err("refused");
    assert_eq!(
        refusal.message,
        "add_pattern_source: feature 'e1' is not a pattern (its kind is extrude), so there is no source list to edit"
    );
    let parsed = parse_mutation(
        &json!({ "type": "remove_mirror_source", "featureId": "nope", "index": 0 }).to_string(),
    )
    .expect("parses");
    let refusal = parsed
        .apply(&mut doc, &PartContext::default())
        .expect_err("refused");
    assert_eq!(
        refusal.message,
        "remove_mirror_source: feature 'nope' is not a feature mirror, so there is no source list to edit"
    );
}

#[test]
fn a_legacy_source_seeds_the_list_a_chip_toggles() {
    let mut doc = json!({ "features": [
        { "id": "p1", "kind": "circular_pattern", "circular_pattern": { "source_feature": "@a" } }
    ] });
    run(
        &mut doc,
        json!({ "type": "add_pattern_source", "featureId": "p1", "sourceFeature": "@b" }),
    );
    assert_eq!(
        doc["features"][0]["circular_pattern"],
        json!({ "source_features": ["@a", "@b"] })
    );
}

#[test]
fn instance_targets_fold_the_retired_sketch_key_in_front() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_instance_pattern", "featureId": "i1", "sketch": "@s1", "targets": ["@p", "@s1"] }),
    );
    assert_eq!(
        last(&doc)["instance_pattern"],
        json!({ "subject": "body", "operation": "add", "targets": ["@s1", "@p"] })
    );
}

#[test]
fn a_variable_add_makes_its_label_a_unique_identifier() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_variable", "featureId": "v1", "label": "my width" }),
    );
    run(
        &mut doc,
        json!({ "type": "add_variable", "featureId": "v2", "label": "my width", "expression": "2*3" }),
    );
    assert_eq!(doc["features"][0]["label"], json!("my_width"));
    assert_eq!(doc["features"][1]["label"], json!("my_width_2"));
    assert_eq!(
        doc["features"][1]["variable"],
        json!({ "expression": "2*3" })
    );
}

#[test]
fn a_helix_angle_on_a_degenerate_end_is_refused() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_helix", "featureId": "h1", "helix_angle": 89.99999994 }),
    );
    assert_eq!(doc["features"], json!([]));
    run(
        &mut doc,
        json!({ "type": "add_helix", "featureId": "h1", "auto_hidden": true }),
    );
    assert_eq!(last(&doc)["auto_hidden"], json!(true));
    assert_eq!(last(&doc)["helix"].get("auto_hidden"), None);
}

#[test]
fn a_hole_through_all_drops_the_default_depth_and_an_empty_target() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_hole", "featureId": "h1", "depth_mode": "through_all", "target": "" }),
    );
    assert_eq!(
        last(&doc)["hole"],
        json!({ "sketch": "", "diameter": 10, "depth_mode": "through_all", "direction": "normal" })
    );
}

#[test]
fn a_transform_given_euler_angles_drops_the_seeded_axis_angle() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_transform", "featureId": "t1", "rotation_euler": [1, 2, 3.0000004] }),
    );
    let transform = &last(&doc)["transform"];
    assert_eq!(transform.get("rotation_angle"), None);
    assert_eq!(transform["rotation_euler"], json!([1, 2, 3]));
}

#[test]
fn an_unknown_split_side_is_refused() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_split", "featureId": "s1", "keep": "left" }),
    );
    assert_eq!(doc["features"], json!([]));
    run(
        &mut doc,
        json!({ "type": "add_split", "featureId": "s1", "keep": "both" }),
    );
    assert_eq!(
        last(&doc)["split"],
        json!({ "bodies": [], "plane": "", "keep": "both" })
    );
}

#[test]
fn the_sheet_view_writes_beside_the_params() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_sheet_metal_start", "featureId": "m1", "rips": { "gap": 1, "junk": 2 } }),
    );
    assert_eq!(last(&doc)["sheet_metal_start"]["rips"], json!({ "gap": 1 }));
    run(
        &mut doc,
        json!({ "type": "set_sheet_view", "featureId": "m1", "view": "flat" }),
    );
    run(
        &mut doc,
        json!({ "type": "set_sheet_view", "featureId": "m1", "view": "sideways" }),
    );
    assert_eq!(last(&doc)["sheet_view"], json!("flat"));
}

#[test]
fn an_unknown_payload_key_is_not_a_mutation() {
    let error = apply_json(
        &base().to_string(),
        &json!({ "type": "add_fillet", "featureId": "f1", "colour": "red" }).to_string(),
        "",
    )
    .expect_err("refused");
    assert!(error.starts_with("the mutation cannot be read"), "{error}");
}

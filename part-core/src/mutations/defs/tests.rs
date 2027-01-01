use serde_json::{json, Value};

use crate::doc::PartDoc;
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

fn refusal(doc: &mut Value, mutation: Value) -> String {
    let parsed = parse_mutation(&mutation.to_string()).expect("the payload parses");
    parsed
        .apply(doc, &PartContext::default())
        .expect_err("the reducer refuses")
        .message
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
fn switching_an_extrude_to_cut_takes_the_opposite_side_of_the_normals_material() {
    for operation in [json!(null), json!("add"), json!("new")] {
        let mut extrude = json!({ "distance": 10, "direction": "normal" });
        if !operation.is_null() {
            extrude["operation"] = operation.clone();
        }
        let mut doc =
            json!({ "features": [{ "id": "e1", "kind": "extrude", "extrude": extrude }] });
        run(
            &mut doc,
            json!({ "type": "set_extrude_field", "featureId": "e1", "field": "operation", "value": "cut" }),
        );
        // An absent direction reads as normal, so the flip must store reverse
        // rather than leave the key out and let the default undo it.
        assert_eq!(
            doc["features"][0]["extrude"],
            json!({ "distance": 10, "direction": "reverse", "operation": "cut" }),
            "from {operation}"
        );
    }
}

#[test]
fn switching_a_bare_extrude_to_cut_writes_an_explicit_reverse() {
    // Both keys absent: operation reads as add and direction as normal, so the
    // flip must write the reverse rather than leave the key out.
    let mut doc = json!({ "features": [{ "id": "e1", "kind": "extrude", "extrude": {} }] });
    run(
        &mut doc,
        json!({ "type": "set_extrude_field", "featureId": "e1", "field": "operation", "value": "cut" }),
    );
    assert_eq!(
        doc["features"][0]["extrude"],
        json!({ "operation": "cut", "direction": "reverse" })
    );
}

#[test]
fn switching_a_cut_back_to_add_returns_the_normal_side() {
    let mut doc = json!({ "features": [
        { "id": "e1", "kind": "extrude", "extrude": { "distance": 10, "direction": "reverse", "operation": "cut" } }
    ] });
    run(
        &mut doc,
        json!({ "type": "set_extrude_field", "featureId": "e1", "field": "operation", "value": "add" }),
    );
    // An explicit normal, not a deleted key: a document that carried a
    // direction keeps one, and one undo restores both halves.
    assert_eq!(
        doc["features"][0]["extrude"],
        json!({ "distance": 10, "direction": "normal", "operation": "add" })
    );
}

#[test]
fn switching_a_cut_back_to_add_by_clearing_the_operation_returns_the_normal_side() {
    let mut doc = json!({ "features": [
        { "id": "e1", "kind": "extrude", "extrude": { "distance": 10, "direction": "reverse", "operation": "cut" } }
    ] });
    run(
        &mut doc,
        json!({ "type": "set_extrude_field", "featureId": "e1", "field": "operation", "value": null }),
    );
    // A cleared operation reads as add, so the clear takes the same flip.
    assert_eq!(
        doc["features"][0]["extrude"],
        json!({ "distance": 10, "direction": "normal" })
    );
}

#[test]
fn changing_to_new_or_between_the_same_operation_leaves_the_direction_alone() {
    let cases = [
        ("add", "normal", "new", "normal"),
        ("new", "reverse", "add", "reverse"),
        ("new", "normal", "add", "normal"),
        ("cut", "normal", "add", "normal"),
        ("cut", "reverse", "new", "reverse"),
        ("add", "reverse", "cut", "reverse"),
        ("cut", "reverse", "cut", "reverse"),
    ];
    for (from, direction, to, expected) in cases {
        let mut doc = json!({ "features": [
            { "id": "e1", "kind": "extrude", "extrude": { "distance": 10, "direction": direction, "operation": from } }
        ] });
        run(
            &mut doc,
            json!({ "type": "set_extrude_field", "featureId": "e1", "field": "operation", "value": to }),
        );
        assert_eq!(
            doc["features"][0]["extrude"]["direction"], expected,
            "from {from} to {to}"
        );
    }
}

#[test]
fn a_symmetric_extrude_keeps_symmetric_across_an_operation_change() {
    let cases = [("add", "cut"), ("cut", "add")];
    for (from, to) in cases {
        let mut doc = json!({ "features": [
            { "id": "e1", "kind": "extrude", "extrude": { "distance": 10, "direction": "symmetric", "operation": from } }
        ] });
        run(
            &mut doc,
            json!({ "type": "set_extrude_field", "featureId": "e1", "field": "operation", "value": to }),
        );
        assert_eq!(
            doc["features"][0]["extrude"]["direction"], "symmetric",
            "from {from} to {to}"
        );
    }
}

#[test]
fn switching_termination_to_through_all_preselects_cut_and_the_side_flip() {
    let cases = [
        (
            json!({}),
            json!({ "termination": "through_all", "operation": "cut", "direction": "reverse" }),
        ),
        (
            json!({ "operation": "add", "direction": "normal", "distance": 10 }),
            json!({ "termination": "through_all", "operation": "cut", "direction": "reverse" }),
        ),
        (
            json!({ "operation": "new", "direction": "normal", "distance": 10 }),
            json!({ "termination": "through_all", "operation": "cut", "direction": "reverse" }),
        ),
        (
            json!({ "operation": "add", "direction": "reverse", "distance": 10 }),
            json!({ "termination": "through_all", "operation": "cut", "direction": "reverse" }),
        ),
        (
            json!({ "operation": "add", "direction": "symmetric", "distance": 10 }),
            json!({ "termination": "through_all", "operation": "cut", "direction": "symmetric" }),
        ),
        (
            json!({ "operation": "cut", "direction": "normal", "distance": 10 }),
            json!({ "termination": "through_all", "operation": "cut", "direction": "normal" }),
        ),
    ];
    for (extrude, expected) in cases {
        let mut doc =
            json!({ "features": [{ "id": "e1", "kind": "extrude", "extrude": extrude.clone() }] });
        run(
            &mut doc,
            json!({ "type": "set_extrude_field", "featureId": "e1", "field": "termination", "value": "through_all" }),
        );
        assert_eq!(doc["features"][0]["extrude"], expected, "from {extrude}");
    }
}

#[test]
fn leaving_through_all_keeps_the_preselected_operation_and_side() {
    let mut doc = json!({ "features": [
        { "id": "e1", "kind": "extrude", "extrude": {
            "operation": "cut", "direction": "reverse", "termination": "through_all"
        } }
    ] });
    run(
        &mut doc,
        json!({ "type": "set_extrude_field", "featureId": "e1", "field": "termination", "value": "blind" }),
    );
    assert_eq!(
        doc["features"][0]["extrude"],
        json!({
            "operation": "cut", "direction": "reverse", "termination": "blind", "distance": 10
        })
    );
}

#[test]
fn setting_any_other_extrude_field_never_runs_the_operation_flip() {
    let mut doc = json!({ "features": [
        { "id": "e1", "kind": "extrude", "extrude": { "distance": 10, "direction": "normal", "operation": "cut" } }
    ] });
    // The direction write moves the value, so a flip keyed on the field alone
    // would show up as a changed operation instead of a clean direction edit.
    run(
        &mut doc,
        json!({ "type": "set_extrude_field", "featureId": "e1", "field": "direction", "value": "symmetric" }),
    );
    run(
        &mut doc,
        json!({ "type": "set_extrude_field", "featureId": "e1", "field": "distance", "value": 12 }),
    );
    assert_eq!(
        doc["features"][0]["extrude"],
        json!({ "distance": 12, "direction": "symmetric", "operation": "cut" })
    );
}

#[test]
fn an_inline_extrude_cut_stores_its_direction_as_authored() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_extrude", "featureId": "e1", "sketchQuery": "@s1", "distance": 5,
                "operation": "cut", "direction": "normal" }),
    );
    assert_eq!(
        last(&doc)["extrude"],
        json!({ "sketch": ["@s1"], "distance": 5, "direction": "normal", "operation": "cut" })
    );
}

#[test]
fn a_revolve_operation_change_leaves_its_direction_alone() {
    // A revolve's direction is a rotation sense, not a side of the material,
    // so the extrude flip must not reach it.
    let mut doc = json!({ "features": [
        { "id": "r1", "kind": "revolve", "revolve": { "angle": 360, "direction": "normal" } }
    ] });
    run(
        &mut doc,
        json!({ "type": "set_revolve_field", "featureId": "r1", "field": "operation", "value": "cut" }),
    );
    assert_eq!(
        doc["features"][0]["revolve"],
        json!({ "angle": 360, "direction": "normal", "operation": "cut" })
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
fn a_union_boolean_tool_pick_lands_in_tools_and_removes_from_tools() {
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
    assert_eq!(last(&doc)["boolean"]["target"], json!(""));
    assert_eq!(last(&doc)["boolean"]["tools"], json!(["@a", "@b", "@c"]));
    run(
        &mut doc,
        json!({ "type": "remove_boolean_tool", "featureId": "b1", "tool": "@a" }),
    );
    assert_eq!(last(&doc)["boolean"]["target"], json!(""));
    assert_eq!(last(&doc)["boolean"]["tools"], json!(["@b", "@c"]));
    run(
        &mut doc,
        json!({ "type": "set_boolean_field", "featureId": "b1", "field": "target", "value": "@base" }),
    );
    assert_eq!(last(&doc)["boolean"]["target"], json!("@base"));
    assert_eq!(last(&doc)["boolean"]["tools"], json!(["@b", "@c"]));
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
fn an_instance_pattern_add_and_setter_carry_delete_original() {
    let mut doc = base();
    run(
        &mut doc,
        json!({
            "type": "add_instance_pattern",
            "featureId": "i1",
            "operation": "new",
            "delete_original": true,
            "targets": ["@p"],
        }),
    );
    assert_eq!(
        last(&doc)["instance_pattern"]["delete_original"],
        json!(true)
    );
    run(
        &mut doc,
        json!({
            "type": "set_instance_pattern_field",
            "featureId": "i1",
            "field": "delete_original",
            "value": false,
        }),
    );
    assert_eq!(
        last(&doc)["instance_pattern"]["delete_original"],
        json!(false)
    );
    run(
        &mut doc,
        json!({
            "type": "set_instance_pattern_field",
            "featureId": "i1",
            "field": "delete_original",
            "value": null,
        }),
    );
    assert_eq!(last(&doc)["instance_pattern"].get("delete_original"), None);
}

#[test]
fn an_instance_pattern_add_and_setter_carry_cut_with_its_target() {
    let mut doc = base();
    run(
        &mut doc,
        json!({
            "type": "add_instance_pattern",
            "featureId": "i1",
            "operation": "cut",
            "target_body": "@body_t",
            "targets": ["@p"],
        }),
    );
    assert_eq!(last(&doc)["instance_pattern"]["operation"], json!("cut"));
    assert_eq!(
        last(&doc)["instance_pattern"]["target_body"],
        json!("@body_t")
    );
    run(
        &mut doc,
        json!({
            "type": "set_instance_pattern_field",
            "featureId": "i1",
            "field": "target_body",
            "value": "@body_t2",
        }),
    );
    assert_eq!(
        last(&doc)["instance_pattern"]["target_body"],
        json!("@body_t2")
    );
}

#[test]
fn cut_without_a_target_is_a_no_op_on_the_instance_pattern() {
    let mut doc = base();
    for target in [json!(null), json!(""), json!("   ")] {
        run(
            &mut doc,
            json!({ "type": "add_instance_pattern", "featureId": "i1", "operation": "cut",
                    "targets": ["@p"], "target_body": target }),
        );
    }
    assert_eq!(doc["features"], json!([]));

    run(
        &mut doc,
        json!({ "type": "add_instance_pattern", "featureId": "i1", "operation": "add",
                "targets": ["@p"] }),
    );
    run(
        &mut doc,
        json!({ "type": "set_instance_pattern_field", "featureId": "i1",
                "field": "operation", "value": "cut" }),
    );
    assert_eq!(last(&doc)["instance_pattern"]["operation"], json!("add"));

    run(
        &mut doc,
        json!({ "type": "set_instance_pattern_field", "featureId": "i1",
                "field": "target_body", "value": "@body_t" }),
    );
    run(
        &mut doc,
        json!({ "type": "set_instance_pattern_field", "featureId": "i1",
                "field": "operation", "value": "cut" }),
    );
    for target in [json!(null), json!(""), json!("   ")] {
        run(
            &mut doc,
            json!({ "type": "set_instance_pattern_field", "featureId": "i1",
                    "field": "target_body", "value": target }),
        );
    }
    assert_eq!(
        last(&doc)["instance_pattern"]["target_body"],
        json!("@body_t")
    );
    assert_eq!(last(&doc)["instance_pattern"]["operation"], json!("cut"));
}

#[test]
fn the_other_pattern_kinds_refuse_cut_in_the_reducer() {
    let mut doc = base();
    for (kind, extra) in [
        ("add_linear_pattern", json!({})),
        ("add_circular_pattern", json!({})),
        ("add_curve_pattern", json!({})),
        ("add_pattern", json!({ "mode": "linear" })),
    ] {
        let mut payload = json!({
            "type": kind, "featureId": "p1", "operation": "cut", "target_body": "@body_t",
        });
        for (key, value) in extra.as_object().unwrap() {
            payload[key] = value.clone();
        }
        run(&mut doc, payload);
    }
    assert_eq!(doc["features"], json!([]));

    for kind in ["linear_pattern", "circular_pattern", "curve_pattern"] {
        let doc_before = json!({ "features": [
            { "id": "p1", "kind": kind, kind: { "subject": "body", "operation": "add" } }
        ] });
        let mut doc = doc_before.clone();
        let setter = match kind {
            "linear_pattern" => "set_linear_pattern_field",
            "circular_pattern" => "set_circular_pattern_field",
            _ => "set_curve_pattern_field",
        };
        run(
            &mut doc,
            json!({ "type": setter, "featureId": "p1", "field": "operation", "value": "cut" }),
        );
        assert_eq!(doc, doc_before, "{kind} kept its add operation");
    }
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
        json!({ "sketch": [], "diameter": 10, "depth_mode": "through_all", "direction": "reverse" })
    );
}

#[test]
fn a_hole_add_takes_a_string_or_list_sketch_and_stores_a_list() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_hole", "featureId": "h1", "sketch": "@s1", "direction": "normal" }),
    );
    assert_eq!(last(&doc)["hole"]["sketch"], json!(["@s1"]));
    assert_eq!(last(&doc)["hole"]["direction"], json!("normal"));
    run(
        &mut doc,
        json!({ "type": "add_hole", "featureId": "h2", "sketch": ["vertex:s1:l1:start", "vertex:s1:l1:end"] }),
    );
    assert_eq!(
        last(&doc)["hole"]["sketch"],
        json!(["vertex:s1:l1:start", "vertex:s1:l1:end"])
    );
    assert_eq!(last(&doc)["hole"]["direction"], json!("reverse"));
}

#[test]
fn hole_locations_toggle_and_remove_and_the_setter_stores_a_list() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_hole", "featureId": "h1", "sketch": "@s1" }),
    );
    run(
        &mut doc,
        json!({ "type": "add_hole_location", "featureId": "h1", "locationQuery": "vertex:s1:l1:start" }),
    );
    assert_eq!(
        last(&doc)["hole"]["sketch"],
        json!(["@s1", "vertex:s1:l1:start"])
    );
    // A repeat toggles the location out.
    run(
        &mut doc,
        json!({ "type": "add_hole_location", "featureId": "h1", "locationQuery": "vertex:s1:l1:start" }),
    );
    assert_eq!(last(&doc)["hole"]["sketch"], json!(["@s1"]));
    run(
        &mut doc,
        json!({ "type": "add_hole_location", "featureId": "h1", "locationQuery": "vertex:s1:l1:start" }),
    );
    run(
        &mut doc,
        json!({ "type": "remove_hole_location", "featureId": "h1", "index": 0 }),
    );
    assert_eq!(last(&doc)["hole"]["sketch"], json!(["vertex:s1:l1:start"]));
    run(
        &mut doc,
        json!({ "type": "set_hole_field", "featureId": "h1", "field": "sketch", "value": "@s2" }),
    );
    assert_eq!(last(&doc)["hole"]["sketch"], json!(["@s2"]));
    run(
        &mut doc,
        json!({ "type": "set_hole_field", "featureId": "h1", "field": "sketch", "value": "" }),
    );
    assert_eq!(last(&doc)["hole"]["sketch"], json!([]));
}

#[test]
fn hole_locations_rewrite_a_legacy_scalar_sketch_and_clear_reorders() {
    let mut doc = json!({ "features": [{
        "id": "h1", "kind": "hole",
        "hole": { "sketch": "@s1", "diameter": 10, "depth_mode": "through_all", "direction": "normal" }
    }] });
    run(
        &mut doc,
        json!({ "type": "add_hole_location", "featureId": "h1", "locationQuery": "vertex:s1:l1:start" }),
    );
    assert_eq!(
        doc["features"][0]["hole"]["sketch"],
        json!(["@s1", "vertex:s1:l1:start"])
    );
    run(
        &mut doc,
        json!({ "type": "remove_hole_location", "featureId": "h1", "index": 0 }),
    );
    assert_eq!(
        doc["features"][0]["hole"]["sketch"],
        json!(["vertex:s1:l1:start"])
    );
    run(
        &mut doc,
        json!({ "type": "clear_pick_field", "featureId": "h1", "field": "sketch" }),
    );
    assert_eq!(doc["features"][0]["hole"]["sketch"], json!([]));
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
fn a_transform_seeds_manual_kind_and_accepts_a_translation_kind_inline() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_transform", "featureId": "t1" }),
    );
    assert_eq!(last(&doc)["transform"]["kind"], json!("manual"));
    run(
        &mut doc,
        json!({
            "type": "add_transform", "featureId": "t2", "kind": "target",
            "translation_from": "@builtin_origin", "translation_to": "@sk1/p1/xy",
        }),
    );
    let transform = &last(&doc)["transform"];
    assert_eq!(transform["kind"], json!("target"));
    assert_eq!(transform["translation_from"], json!("@builtin_origin"));
    assert_eq!(transform["translation_to"], json!("@sk1/p1/xy"));
}

#[test]
fn a_transform_added_with_both_point_refs_and_no_kind_keeps_the_legacy_shape() {
    let mut doc = base();
    run(
        &mut doc,
        json!({
            "type": "add_transform", "featureId": "t1",
            "translation_from": "@builtin_origin", "translation_to": "@sk1/p1/xy",
        }),
    );
    let transform = &last(&doc)["transform"];
    assert_eq!(transform.get("kind"), None);
    assert_eq!(transform["translation_from"], json!("@builtin_origin"));
    assert_eq!(transform["translation_to"], json!("@sk1/p1/xy"));
}

#[test]
fn transform_mutations_refuse_unread_translation_fields_for_the_active_kind() {
    let mut doc = base();
    let manual = refusal(
        &mut doc,
        json!({
            "type": "add_transform", "featureId": "t1", "kind": "manual",
            "translation_from": "@builtin_origin",
        }),
    );
    assert!(
        manual.contains("translation_from is not read in manual mode"),
        "{manual}"
    );
    let target = refusal(
        &mut doc,
        json!({
            "type": "add_transform", "featureId": "t1", "kind": "target",
            "translation": [1, 0, 0],
        }),
    );
    assert!(
        target.contains("translation is not read in target mode"),
        "{target}"
    );
    let directive = refusal(
        &mut doc,
        json!({
            "type": "add_transform", "featureId": "t1", "kind": "directive_length",
            "distance": 5,
        }),
    );
    assert!(
        directive.contains("distance is not read in directive_length mode"),
        "{directive}"
    );
    run(
        &mut doc,
        json!({
            "type": "add_transform", "featureId": "t1", "kind": "target",
            "translation_from": "@builtin_origin", "translation_to": "@sk1/p1/xy",
        }),
    );
    let setter = refusal(
        &mut doc,
        json!({
            "type": "set_transform_field", "featureId": "t1",
            "field": "translation", "value": [1, 0, 0],
        }),
    );
    assert!(
        setter.contains("translation is not read in target mode"),
        "{setter}"
    );
    run(
        &mut doc,
        json!({
            "type": "set_transform_field", "featureId": "t1",
            "field": "translation_to", "value": "@sk1/p2/xy",
        }),
    );
    // A null clear is always allowed, including for another kind's field.
    run(
        &mut doc,
        json!({
            "type": "set_transform_field", "featureId": "t1",
            "field": "translation", "value": null,
        }),
    );
    // The legacy no-kind pair infers target for the setter too.
    let mut legacy = base();
    run(
        &mut legacy,
        json!({
            "type": "add_transform", "featureId": "t2",
            "translation_from": "@a", "translation_to": "@b",
        }),
    );
    let legacy_refusal = refusal(
        &mut legacy,
        json!({
            "type": "set_transform_field", "featureId": "t2",
            "field": "translation", "value": [1, 0, 0],
        }),
    );
    assert!(
        legacy_refusal.contains("translation is not read in target mode"),
        "{legacy_refusal}"
    );
}

#[test]
fn transform_mutations_refuse_a_negative_distance() {
    let mut doc = base();
    let add = refusal(
        &mut doc,
        json!({
            "type": "add_transform", "featureId": "t1", "kind": "direction_distance",
            "direction_query": "?1", "distance": -2,
        }),
    );
    assert!(add.contains("must be 0 or more"), "{add}");
    run(
        &mut doc,
        json!({
            "type": "add_transform", "featureId": "t1", "kind": "direction_distance",
            "direction_query": "?1", "distance": 2,
        }),
    );
    let set = refusal(
        &mut doc,
        json!({
            "type": "set_transform_field", "featureId": "t1",
            "field": "distance", "value": -1,
        }),
    );
    assert!(set.contains("must be 0 or more"), "{set}");
}

#[test]
fn an_unknown_split_side_is_refused() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_split", "featureId": "s1", "keep": "left" }),
    );
    assert_eq!(doc["features"], json!([]));
}

#[test]
fn a_split_stores_both_by_default_and_keeps_an_explicit_side() {
    let mut doc = base();
    run(&mut doc, json!({ "type": "add_split", "featureId": "s1" }));
    assert_eq!(
        last(&doc)["split"],
        json!({ "bodies": [], "plane": "", "keep": "both" })
    );
    run(
        &mut doc,
        json!({ "type": "add_split", "featureId": "s2", "keep": "above" }),
    );
    assert_eq!(last(&doc)["split"]["keep"], json!("above"));
}

#[test]
fn an_edge_flange_stores_and_clears_offsets() {
    let mut doc = base();
    run(
        &mut doc,
        json!({
            "type": "add_sheet_edge_flange", "featureId": "fl1", "edges": ["?e1"],
            "length": 10, "start_offset": 2, "end_offset": "3+1",
        }),
    );
    let flange = &last(&doc)["sheet_edge_flange"];
    assert_eq!(flange["start_offset"], json!(2));
    assert_eq!(flange["end_offset"], json!("3+1"));
    run(
        &mut doc,
        json!({
            "type": "set_sheet_edge_flange_field", "featureId": "fl1",
            "field": "start_offset", "value": null,
        }),
    );
    assert_eq!(last(&doc)["sheet_edge_flange"].get("start_offset"), None);
    run(
        &mut doc,
        json!({
            "type": "set_sheet_edge_flange_field", "featureId": "fl1",
            "field": "end_offset", "value": 4.5,
        }),
    );
    assert_eq!(last(&doc)["sheet_edge_flange"]["end_offset"], json!(4.5));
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
fn a_sheet_bend_add_stores_defaults_and_a_setter_clears_the_radius() {
    let mut doc = base();
    run(
        &mut doc,
        json!({ "type": "add_sheet_bend", "featureId": "sb1", "line": "@sk1/line1" }),
    );
    assert_eq!(
        last(&doc),
        &json!({
            "id": "sb1", "kind": "sheet_bend", "label": "Sheet bend",
            "sheet_bend": {
                "line": "@sk1/line1", "angle": 90, "direction": "up",
                "fixed_side": "left", "line_position": "middle"
            }
        })
    );
    run(
        &mut doc,
        json!({ "type": "set_sheet_bend_field", "featureId": "sb1", "field": "radius", "value": 2 }),
    );
    assert_eq!(last(&doc)["sheet_bend"]["radius"], json!(2));
    run(
        &mut doc,
        json!({ "type": "set_sheet_bend_field", "featureId": "sb1", "field": "radius", "value": null }),
    );
    assert_eq!(last(&doc)["sheet_bend"].get("radius"), None);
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

#[test]
fn k_on_an_edge_flange_is_refused_with_the_convert_hint() {
    let doc = base().to_string();
    for payload in [
        json!({ "type": "add_sheet_edge_flange", "featureId": "fl1", "edges": ["@e"], "k": 0.4 }),
        json!({ "type": "set_sheet_edge_flange_field", "featureId": "fl1", "field": "k", "value": 0.4 }),
    ] {
        let error = apply_json(&doc, &payload.to_string(), "").expect_err("refused");
        assert!(error.contains("Convert"), "{error}");
    }
}

#[test]
fn an_edge_flange_with_position_is_refused_as_an_unknown_field() {
    let error = serde_json::from_value::<PartDoc>(json!({
        "features": [{
            "id": "fl1", "kind": "sheet_edge_flange",
            "sheet_edge_flange": {
                "edges": ["?e1"], "length": 10, "position": "bend_outside"
            }
        }]
    }))
    .expect_err("position is no longer a field")
    .to_string();
    assert!(error.contains("unknown field `position`"), "{error}");
}

#[test]
fn the_edge_flange_mutation_vocabulary_has_no_position() {
    let error = parse_mutation(
        &json!({
            "type": "add_sheet_edge_flange", "featureId": "fl1",
            "edges": ["?e1"], "length": 10, "position": "bend_outside"
        })
        .to_string(),
    )
    .expect_err("position is no longer a mutation field");
    assert!(error.contains("unknown field `position`"), "{error}");

    let mut doc = base();
    run(
        &mut doc,
        json!({
            "type": "add_sheet_edge_flange", "featureId": "fl1",
            "edges": ["?e1"], "length": 10
        }),
    );
    let before = doc.clone();
    run(
        &mut doc,
        json!({
            "type": "set_sheet_edge_flange_field", "featureId": "fl1",
            "field": "position", "value": "bend_outside"
        }),
    );
    assert_eq!(doc, before);
}

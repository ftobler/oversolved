//! `add_constraint` against the TypeScript applier's pinned behaviour: the
//! outcome, the warning sentences, the inferred-point materialization and the
//! JavaScript arithmetic traps (parseFloat, `||` defaults).

use serde_json::{json, Value};

use doc_core::ids::IdSource;

use crate::mutations::ConstraintValue;

use super::add_constraint::{
    add_constraint, add_entity_with_constraint, parse_target, AddEnv, ConstraintAdd,
    EntityWithConstraint, Outcome,
};
use super::inferred_points::{add_dock, add_point_at_intersection, js_parse_float};

fn sketch(entities: Value, initial: Value, constraints: Value) -> Value {
    json!({
        "features": [{
            "id": "sk",
            "kind": "sketch",
            "entities": entities,
            "initial": initial,
            "constraints": constraints,
        }],
    })
}

fn sample() -> Value {
    sketch(
        json!([
            { "id": "l1", "kind": "line" },
            { "id": "l2", "kind": "line" },
            { "id": "c1", "kind": "circle" },
            { "id": "p1", "kind": "point" },
        ]),
        json!({ "l1": [0, 0, 10, 0], "l2": [0, 5, 10, 5], "c1": [5, 5, 3], "p1": [1, 2] }),
        json!([]),
    )
}

/// Run one add with a seeded mint, returning the outcome and the warnings.
fn run(doc: &mut Value, add: ConstraintAdd) -> (Outcome, Vec<String>) {
    let mut source = IdSource::new(7);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let mut env = AddEnv {
        brep_operands: &brep,
        mint: &mut mint,
        warnings: &mut warnings,
    };
    let outcome = add_constraint(doc, "sk", add, &mut env).expect("no refusal");
    let messages = warnings
        .iter()
        .map(|w| w["message"].as_str().unwrap_or("").to_string())
        .collect();
    (outcome, messages)
}

fn targets(list: &[&str]) -> Vec<String> {
    list.iter().map(|t| (*t).to_string()).collect()
}

fn rows(doc: &Value) -> &Vec<Value> {
    doc["features"][0]["constraints"].as_array().unwrap()
}

#[test]
fn a_pair_kind_stores_a_and_b_in_the_wire_form() {
    let mut doc = sample();
    let (outcome, warnings) = run(
        &mut doc,
        ConstraintAdd::plain(
            "coincident",
            targets(&["vertex:sk:l1:end", "vertex:sk:c1:center"]),
        ),
    );
    assert_eq!(outcome, Outcome::Added);
    assert!(warnings.is_empty());
    assert_eq!(rows(&doc)[0]["a"], "$l1end");
    assert_eq!(rows(&doc)[0]["b"], "$c1center");
}

#[test]
fn an_exact_copy_is_a_duplicate_with_the_named_row() {
    let mut doc = sample();
    run(
        &mut doc,
        ConstraintAdd::plain("parallel", targets(&["$l1", "$l2"])),
    );
    let (outcome, warnings) = run(
        &mut doc,
        ConstraintAdd::plain("parallel", targets(&["$l2", "$l1"])),
    );
    assert_eq!(outcome, Outcome::Duplicate);
    assert_eq!(
        warnings,
        vec!["applyAddConstraint: parallel on line 2, line 1 is already parallel 1; a duplicate adds nothing"]
    );
    assert_eq!(rows(&doc).len(), 1);
}

#[test]
fn the_arity_and_kind_rules_refuse_with_the_registry_sentence() {
    let mut doc = sample();
    let (outcome, warnings) = run(&mut doc, ConstraintAdd::plain("parallel", Vec::new()));
    assert_eq!(outcome, Outcome::Refused);
    assert_eq!(
        warnings,
        vec!["applyAddConstraint: Parallel needs two operands (two lines), got none"]
    );
    let (_, warnings) = run(
        &mut doc,
        ConstraintAdd::plain("equal_length", targets(&["$l1", "$c1"])),
    );
    assert_eq!(
        warnings,
        vec!["applyAddConstraint: equal_length does not apply to line and circle"]
    );
    let (_, warnings) = run(
        &mut doc,
        ConstraintAdd::plain("tangent", targets(&["$l1", "$l2"])),
    );
    assert_eq!(
        warnings,
        vec!["applyAddConstraint: tangent does not apply to line"]
    );
    assert!(rows(&doc).is_empty());
}

#[test]
fn a_point_first_line_distance_swaps_to_line_first() {
    let mut doc = sample();
    let mut add = ConstraintAdd::plain(
        "line_distance",
        targets(&["vertex:sk:p1:xy", "entity:sk:l1"]),
    );
    add.value = Some(ConstraintValue::Number(2.0));
    run(&mut doc, add);
    assert_eq!(rows(&doc)[0]["a"], "$l1");
    assert_eq!(rows(&doc)[0]["b"], "$p1xy");
}

#[test]
fn a_line_distance_without_a_whole_line_is_refused() {
    for pair in [
        ["vertex:sk:l1:end", "entity:sk:c1"],
        ["entity:sk:c1", "vertex:sk:l1:end"],
        ["$l1end", "$p1xy"],
        ["@builtin_origin", "entity:sk:c1"],
    ] {
        let mut doc = sample();
        let mut add = ConstraintAdd::plain("line_distance", targets(&pair));
        add.value = Some(ConstraintValue::Number(5.0));
        let (outcome, warnings) = run(&mut doc, add);
        assert_eq!(outcome, Outcome::Refused, "{pair:?}");
        assert_eq!(
            warnings,
            vec!["applyAddConstraint: line distance needs a whole line; use a point distance instead"]
        );
        assert!(rows(&doc).is_empty());
    }
}

#[test]
fn a_distance_takes_a_rim_where_a_row_can_hold_it() {
    const RIM: [&str; 2] = ["vertex:sk:l1:end", "entity:sk:c1"];
    let cases = [
        ("point_distance", RIM, Outcome::Added),
        (
            "line_distance",
            ["entity:sk:l1", "entity:sk:c1"],
            Outcome::Added,
        ),
        ("point_distance_x", RIM, Outcome::Refused),
        ("point_distance_y", RIM, Outcome::Refused),
        (
            "point_distance_x",
            ["vertex:sk:l1:end", "vertex:sk:c1:center"],
            Outcome::Added,
        ),
    ];
    for (kind, pair, want) in cases {
        let mut doc = sample();
        let mut add = ConstraintAdd::plain(kind, targets(&pair));
        add.value = Some(ConstraintValue::Number(5.0));
        add.sign = Some(1.0);
        let (outcome, _) = run(&mut doc, add);
        assert_eq!(outcome, want, "{kind} {pair:?}");
        if want == Outcome::Added {
            assert_eq!(rows(&doc)[0]["sign"], 1, "{kind}");
        }
    }
}

#[test]
fn a_non_finite_value_is_dropped_but_a_nan_radius_is_refused() {
    let mut doc = sample();
    let mut add = ConstraintAdd::plain("length", targets(&["entity:sk:l1"]));
    add.value = Some(ConstraintValue::Number(f64::NAN));
    assert_eq!(run(&mut doc, add).0, Outcome::Added);
    assert!(rows(&doc)[0].get("value").is_none());
    let mut add = ConstraintAdd::plain("radius", targets(&["entity:sk:c1"]));
    add.value = Some(ConstraintValue::Number(f64::NAN));
    let (outcome, warnings) = run(&mut doc, add);
    assert_eq!(outcome, Outcome::Refused);
    assert_eq!(
        warnings,
        vec!["applyAddConstraint: radius NaN is not greater than TOL_TOPOLOGY_MERGE (0.00001), so the curve encloses no area"]
    );
}

#[test]
fn a_negative_length_is_refused_on_the_add_path() {
    let mut doc = sample();
    let mut add = ConstraintAdd::plain("length", targets(&["entity:sk:l1"]));
    add.value = Some(ConstraintValue::Number(-5.0));
    let (outcome, warnings) = run(&mut doc, add);
    assert_eq!(outcome, Outcome::Refused);
    assert_eq!(
        warnings,
        vec!["applyAddConstraint: length must be greater than 0"]
    );
    assert!(rows(&doc).is_empty());
}

#[test]
fn an_identical_expression_value_is_a_duplicate_and_a_different_one_is_not() {
    let mut doc = sketch(
        json!([{ "id": "l1", "kind": "line" }]),
        json!({ "l1": [0, 0, 10, 0] }),
        json!([{ "id": "c0", "kind": "length", "target": "$l1", "value": "width/2" }]),
    );
    let mut add = ConstraintAdd::plain("length", targets(&["$l1"]));
    add.value = Some(ConstraintValue::Expr("width/2".into()));
    assert_eq!(run(&mut doc, add).0, Outcome::Duplicate);

    let mut add = ConstraintAdd::plain("length", targets(&["$l1"]));
    add.value = Some(ConstraintValue::Expr("width/3".into()));
    assert_eq!(run(&mut doc, add).0, Outcome::Added);
    assert_eq!(rows(&doc).last().unwrap()["value"], "width/3");
}

#[test]
fn an_expression_angle_in_the_supplement_quadrant_stores_the_text_and_flag() {
    let mut doc = sketch(
        json!([{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }]),
        json!({ "l1": [2.5, 0, 6.5, 0], "l2": [6.5, 0, 6, 0.5] }),
        json!([]),
    );
    let mut add = ConstraintAdd::plain("angle", targets(&["$l1", "$l2"]));
    add.value = Some(ConstraintValue::Expr("width/2".into()));
    add.pos = Some([-2.0, 1.0]);
    assert_eq!(run(&mut doc, add).0, Outcome::Added);
    assert_eq!(rows(&doc)[0]["value"], "width/2");
    assert_eq!(rows(&doc)[0]["supplement"], true);
}

#[test]
fn a_fresh_angle_label_typed_as_the_supplement_stores_the_number_a_flag_and_a_pos() {
    let mut doc = sketch(
        json!([{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }]),
        json!({ "l1": [2.5, 0, 6.5, 0], "l2": [6.5, 0, 6, 0.5] }),
        json!([]),
    );
    let mut add = ConstraintAdd::plain("angle", targets(&["entity:sk:l1", "entity:sk:l2"]));
    add.value = Some(ConstraintValue::Number(45.0));
    run(&mut doc, add);
    assert_eq!(rows(&doc)[0]["value"], 45.0);
    assert_eq!(rows(&doc)[0]["supplement"], true);
    assert!(rows(&doc)[0]["pos"].is_array());
}

#[test]
fn an_angle_duplicate_compares_theta_across_the_wedge_pairs() {
    // The stored row shows 45 in a supplement wedge: theta 135.
    let stored = || {
        sketch(
            json!([{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }]),
            json!({ "l1": [2.5, 0, 6.5, 0], "l2": [6.5, 0, 6, 0.5] }),
            json!([{
                "id": "c_angle", "kind": "angle", "a": "$l1", "b": "$l2",
                "value": 45, "supplement": true, "pos": [-2, 1],
            }]),
        )
    };
    // 135 placed in a theta wedge is the same theta: a duplicate.
    let mut doc = stored();
    let mut add = ConstraintAdd::plain("angle", targets(&["$l1", "$l2"]));
    add.value = Some(ConstraintValue::Number(135.0));
    add.pos = Some([2.0, 1.0]);
    assert_eq!(run(&mut doc, add).0, Outcome::Duplicate);
    // 45 placed in a theta wedge is theta 45: a conflict, authored.
    let mut doc = stored();
    let mut add = ConstraintAdd::plain("angle", targets(&["$l1", "$l2"]));
    add.value = Some(ConstraintValue::Number(45.0));
    add.pos = Some([2.0, 1.0]);
    assert_eq!(run(&mut doc, add).0, Outcome::Added);
}

#[test]
fn a_number_placed_in_a_supplement_wedge_is_stored_as_typed_with_the_flag() {
    let mut doc = sketch(
        json!([{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }]),
        json!({ "l1": [2.5, 0, 6.5, 0], "l2": [6.5, 0, 6, 0.5] }),
        json!([]),
    );
    let mut add = ConstraintAdd::plain("angle", targets(&["$l1", "$l2"]));
    add.value = Some(ConstraintValue::Number(45.0));
    add.pos = Some([-2.0, 1.0]);
    run(&mut doc, add);
    assert_eq!(rows(&doc)[0]["value"], 45.0);
    assert_eq!(rows(&doc)[0]["supplement"], true);

    let mut doc = sketch(
        json!([{ "id": "l1", "kind": "line" }, { "id": "l2", "kind": "line" }]),
        json!({ "l1": [2.5, 0, 6.5, 0], "l2": [6.5, 0, 6, 0.5] }),
        json!([]),
    );
    let mut add = ConstraintAdd::plain("angle", targets(&["$l1", "$l2"]));
    add.value = Some(ConstraintValue::Number(135.0));
    add.pos = Some([2.0, 1.0]);
    run(&mut doc, add);
    assert_eq!(rows(&doc)[0]["value"], 135.0);
    assert!(rows(&doc)[0].get("supplement").is_none());
}

#[test]
fn a_dock_handle_materializes_one_point_and_reuses_it() {
    let mut doc = sketch(
        json!([{ "id": "l1", "kind": "line" }, { "id": "c1", "kind": "circle" }, { "id": "p1", "kind": "point" }]),
        json!({ "l1": [0, 0, 10, 0], "c1": [5, 3, 3], "p1": [9, 9] }),
        json!([{ "id": "t1", "kind": "tangent", "a": "$l1", "b": "$c1" }]),
    );
    run(
        &mut doc,
        ConstraintAdd::plain("coincident", targets(&["dock:sk:t1", "vertex:sk:p1:xy"])),
    );
    let dock = rows(&doc)
        .iter()
        .find(|c| c["kind"] == "dock")
        .unwrap()
        .clone();
    let point = dock["point"]
        .as_str()
        .unwrap()
        .trim_start_matches('$')
        .trim_end_matches("xy")
        .to_string();
    assert_eq!(doc["features"][0]["initial"][&point], json!([5, 0]));
    run(
        &mut doc,
        ConstraintAdd::plain("horizontal", targets(&["dock:sk:t1", "vertex:sk:l1:start"])),
    );
    assert_eq!(rows(&doc).iter().filter(|c| c["kind"] == "dock").count(), 1);
}

#[test]
fn an_intersection_handle_pins_the_point_to_both_curves() {
    let mut doc = sample();
    let (outcome, _) = run(
        &mut doc,
        ConstraintAdd::plain(
            "coincident",
            targets(&["isect:sk:3.5x:0:l1:c1", "vertex:sk:p1:xy"]),
        ),
    );
    assert_eq!(outcome, Outcome::Added);
    let pins = rows(&doc)
        .iter()
        .filter(|c| c["kind"] == "coincident")
        .count();
    assert_eq!(pins, 3);
}

#[test]
fn a_cross_sketch_operand_is_projected_only_when_the_row_lands() {
    let mut doc = json!({
        "features": [
            { "id": "src", "kind": "sketch", "entities": [{ "id": "e1", "kind": "line" }], "initial": { "e1": [0, 0, 1, 0] } },
            { "id": "sk", "kind": "sketch", "entities": [{ "id": "l1", "kind": "line" }], "initial": { "l1": [0, 0, 1, 1] } },
        ],
    });
    // Refused shape: nothing is written.
    let before = doc.clone();
    let mut source = IdSource::new(3);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let mut env = AddEnv {
        brep_operands: &brep,
        mint: &mut mint,
        warnings: &mut warnings,
    };
    let outcome = add_constraint(
        &mut doc,
        "sk",
        ConstraintAdd::plain("equal_length", targets(&["entity:src:e1"])),
        &mut env,
    )
    .unwrap();
    assert_eq!(outcome, Outcome::Refused);
    assert_eq!(doc, before);
    let outcome = add_constraint(
        &mut doc,
        "sk",
        ConstraintAdd::plain("parallel", targets(&["entity:src:e1", "entity:sk:l1"])),
        &mut env,
    )
    .unwrap();
    assert_eq!(outcome, Outcome::Added);
    let feature = &doc["features"][1];
    let projection = feature["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["kind"] == "projection")
        .unwrap();
    assert_eq!(projection["source"], "@src/e1");
    assert_eq!(feature["entities"].as_array().unwrap().len(), 2);
}

#[test]
fn a_driven_or_held_flag_the_kind_cannot_carry_is_an_error() {
    let mut doc = sample();
    let mut source = IdSource::new(1);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let mut env = AddEnv {
        brep_operands: &brep,
        mint: &mut mint,
        warnings: &mut warnings,
    };
    let mut add = ConstraintAdd::plain("parallel", targets(&["$l1", "$l2"]));
    add.hold = true;
    assert!(add_constraint(&mut doc, "sk", add, &mut env).is_ok());
    let mut add = ConstraintAdd::plain("length", targets(&["$l1"]));
    add.hold = true;
    let error = add_constraint(&mut doc, "sk", add, &mut env).unwrap_err();
    assert!(error.message.contains("cannot be held"));
    let mut add = ConstraintAdd::plain("parallel", targets(&["$l1", "$l2"]));
    add.driven = true;
    let error = add_constraint(&mut doc, "sk", add, &mut env).unwrap_err();
    assert!(error.message.contains("parallel cannot be driven"));
    let mut add = ConstraintAdd::plain("length", targets(&["$l1"]));
    add.driven = true;
    add.value = Some(ConstraintValue::Number(10.0));
    assert!(add_constraint(&mut doc, "sk", add, &mut env).is_ok());
}

#[test]
fn a_size_dimension_rounded_onto_the_floor_is_refused_with_its_warning() {
    let mut doc = sketch(
        json!([{ "id": "c9", "kind": "circle" }]),
        json!({ "c9": [0, 0, 0.00001] }),
        json!([]),
    );
    let ((), warnings) = with_env(|env| {
        super::add_constraint::add_entity_dimension(&mut doc, "sk", "circle", "c9", env).unwrap()
    });
    assert_eq!(
        warnings,
        vec!["applyAddConstraint: radius 0.00001 is not greater than TOL_TOPOLOGY_MERGE (0.00001), so the curve encloses no area"]
    );
    assert!(rows(&doc).is_empty());
}

#[test]
fn a_snapped_entity_lands_before_its_constraint() {
    let mut doc = sample();
    let mut source = IdSource::new(5);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let mut env = AddEnv {
        brep_operands: &brep,
        mint: &mut mint,
        warnings: &mut warnings,
    };
    let params = [10.0, 0.0, 20.0, 0.0];
    let add = EntityWithConstraint {
        kind: "line",
        params: &params,
        vertex_key: "start",
        snap_vertex_id: Some("vertex:sk:l1:end"),
        snap_entity_ref: None,
        constraint_kind: "coincident",
        entity_id: Some("l9"),
        construction: false,
        tangents: None,
        tangent_scale: None,
    };
    add_entity_with_constraint(&mut doc, "sk", &add, &mut env).unwrap();
    assert_eq!(doc["features"][0]["initial"]["l9"], json!([10, 0, 20, 0]));
    assert_eq!(rows(&doc)[0]["a"], "$l9start");
    assert_eq!(rows(&doc)[0]["b"], "$l1end");
}

#[test]
fn parse_float_reads_the_numeric_prefix() {
    assert_eq!(js_parse_float(Some("3.5x")), 3.5);
    assert_eq!(js_parse_float(Some(" -2e1q")), -20.0);
    assert_eq!(js_parse_float(Some(".5")), 0.5);
    assert_eq!(js_parse_float(Some("1e")), 1.0);
    assert_eq!(js_parse_float(Some("-Infinityx")), f64::NEG_INFINITY);
    assert!(js_parse_float(Some("x1")).is_nan());
    assert!(js_parse_float(Some(".")).is_nan());
    assert!(js_parse_float(None).is_nan());
}

#[test]
fn parse_target_keeps_the_typescript_spellings() {
    assert_eq!(parse_target("entity:sk:a:b", "sk").unwrap(), "$a:b");
    assert_eq!(parse_target("vertex:sk:a", "sk").unwrap(), "$a");
    assert_eq!(parse_target("vertex:sk", "sk").unwrap(), "$undefined");
    assert_eq!(parse_target("face:ex:?4;x", "sk").unwrap(), "?4;x");
    assert_eq!(parse_target("plain", "sk").unwrap(), "$plain");
    assert!(parse_target("entity:sk", "sk").is_err());
}

// ─── inferred points, called directly ───
// Ported from the TypeScript `applyAddDock` / `applyAddPointAtIntersection`
// tests, which lost their subject when both moved behind `add_constraint`.

fn tangent_circles() -> Value {
    sketch(
        json!([{ "id": "circA", "kind": "circle" }, { "id": "circB", "kind": "circle" }]),
        json!({ "circA": [0, 0, 5], "circB": [10, 0, 5] }),
        json!([{ "id": "t1", "kind": "tangent", "a": "$circA", "b": "$circB" }]),
    )
}

/// Run `f` with a seeded env, returning its answer and the warning messages.
fn with_env<T>(f: impl FnOnce(&mut AddEnv) -> T) -> (T, Vec<String>) {
    let mut source = IdSource::new(11);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let answer = {
        let mut env = AddEnv {
            brep_operands: &brep,
            mint: &mut mint,
            warnings: &mut warnings,
        };
        f(&mut env)
    };
    let messages = warnings
        .iter()
        .map(|w| w["message"].as_str().unwrap_or("").to_string())
        .collect();
    (answer, messages)
}

fn kinds(doc: &Value, kind: &str) -> usize {
    rows(doc).iter().filter(|c| c["kind"] == kind).count()
}

fn points(doc: &Value) -> Vec<String> {
    doc["features"][0]["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "point")
        .map(|e| e["id"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn a_dock_inserts_a_point_at_the_contact_once() {
    let mut doc = tangent_circles();
    let (first, _) = with_env(|env| add_dock(&mut doc, "sk", [5.0, 0.0], "t1", env));
    let (second, _) = with_env(|env| add_dock(&mut doc, "sk", [5.0, 0.0], "t1", env));
    let pid = first.unwrap();
    assert_eq!(second.as_deref(), Some(pid.as_str()));
    assert_eq!(points(&doc), vec![pid.clone()]);
    assert_eq!(doc["features"][0]["initial"][&pid], json!([5, 0]));
    let dock = rows(&doc).iter().find(|c| c["kind"] == "dock").unwrap();
    assert_eq!(dock["host"], "t1");
    assert_eq!(dock["point"], format!("${pid}xy"));
}

#[test]
fn a_dock_on_a_missing_host_adds_nothing() {
    let mut doc = tangent_circles();
    let (pid, _) = with_env(|env| add_dock(&mut doc, "sk", [5.0, 0.0], "nope", env));
    assert!(pid.is_none());
    assert!(points(&doc).is_empty());
    assert_eq!(kinds(&doc, "dock"), 0);
}

#[test]
fn an_existing_dock_reuses_only_a_live_point() {
    for (point, live) in [
        (json!({ "entity": "ghost", "point": "xy" }), false),
        (json!("$ghostxy"), false),
        (json!({ "entity": "live", "point": "xy" }), true),
    ] {
        let mut doc = tangent_circles();
        let feature = &mut doc["features"][0];
        feature["entities"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "live", "kind": "point" }));
        feature["initial"]["live"] = json!([5, 0]);
        feature["constraints"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "d0", "kind": "dock", "point": point, "host": "t1" }));
        let (pid, _) = with_env(|env| add_dock(&mut doc, "sk", [5.0, 0.0], "t1", env));
        assert_eq!(pid.as_deref(), live.then_some("live"));
        assert_eq!(kinds(&doc, "dock"), 1);
        assert_eq!(points(&doc).len(), 1);
    }
}

#[test]
fn a_non_finite_dock_contact_is_refused_with_its_warning() {
    let mut doc = tangent_circles();
    let (pid, warnings) = with_env(|env| add_dock(&mut doc, "sk", [f64::NAN, 0.0], "t1", env));
    assert!(pid.is_none());
    assert_eq!(
        warnings,
        vec!["applyAddDock: ignoring non-finite contact location"]
    );
    assert!(points(&doc).is_empty());
}

#[test]
fn a_bare_sketch_dock_materializes_all_three_containers_then_bails() {
    let mut doc = json!({ "features": [{ "id": "sk", "kind": "sketch" }] });
    let (pid, _) = with_env(|env| add_dock(&mut doc, "sk", [1.0, 1.0], "c_missing", env));
    assert!(pid.is_none());
    assert_eq!(doc["features"][0]["entities"], json!([]));
    assert_eq!(doc["features"][0]["initial"], json!({}));
    assert_eq!(doc["features"][0]["constraints"], json!([]));
}

#[test]
fn an_intersection_with_one_locus_is_a_free_point_and_writes_no_constraints() {
    let mut doc = json!({ "features": [{ "id": "sk", "kind": "sketch" }] });
    let (pid, _) = with_env(|env| add_point_at_intersection(&mut doc, "sk", [2.0, 3.0], &[], env));
    let pid = pid.unwrap().unwrap();
    assert_eq!(doc["features"][0]["initial"][&pid], json!([2, 3]));
    assert!(doc["features"][0].get("constraints").is_none());
}

#[test]
fn an_unknown_sketch_answers_none_for_both_inferred_points() {
    let mut doc = sample();
    let before = doc.clone();
    let (dock, _) = with_env(|env| add_dock(&mut doc, "gone", [0.0, 0.0], "c_len", env));
    let (isect, _) =
        with_env(|env| add_point_at_intersection(&mut doc, "gone", [0.0, 0.0], &["l1"], env));
    assert!(dock.is_none());
    assert!(isect.unwrap().is_none());
    assert_eq!(doc, before);
}

// ─── move_vertex_with_constraint, through the mutation surface ───

fn apply_snap(doc: &mut Value, mutation: Value) -> Vec<String> {
    let mutation: crate::mutations::PartMutation =
        serde_json::from_value(mutation).expect("parses");
    let mut source = IdSource::new(7);
    let report = mutation
        .apply_with_ids(
            doc,
            &crate::mutations::PartContext::default(),
            &mut |bytes| source.mint(bytes),
        )
        .expect("applies");
    report["warnings"]
        .as_array()
        .expect("a warnings list")
        .iter()
        .map(|w| w["message"].as_str().unwrap_or("").to_string())
        .collect()
}

#[test]
fn a_snapped_drop_moves_the_vertex_then_ties_it() {
    let mut doc = sample();
    let warnings = apply_snap(
        &mut doc,
        json!({
            "type": "move_vertex_with_constraint", "featureId": "sk", "entityId": "l1",
            "vertexKey": "end", "to": [20, 5], "constraintKind": "coincident",
            "snapVertexId": "vertex:sk:c1:center",
            "solvedGeometry": { "l2": [0, 6, 10, 6] },
        }),
    );
    assert!(warnings.is_empty());
    let initial = &doc["features"][0]["initial"];
    assert_eq!(initial["l1"], json!([0, 0, 20, 5]));
    // The drag frame is baked before the drop, as `move_vertex` does.
    assert_eq!(initial["l2"], json!([0, 6, 10, 6]));
    assert_eq!(rows(&doc).len(), 1);
    assert_eq!(rows(&doc)[0]["a"], "$l1end");
    assert_eq!(rows(&doc)[0]["b"], "$c1center");
}

#[test]
fn the_vertex_id_wins_and_an_empty_one_hides_the_entity_ref() {
    // `snapVertexId ?? snapEntityRef`: present wins, even when empty, and an
    // empty target authors nothing while the drop still lands.
    let mut doc = sample();
    apply_snap(
        &mut doc,
        json!({
            "type": "move_vertex_with_constraint", "featureId": "sk", "entityId": "l1",
            "vertexKey": "start", "to": [1, 1], "constraintKind": "coincident",
            "snapVertexId": "", "snapEntityRef": "entity:sk:l2",
        }),
    );
    assert_eq!(doc["features"][0]["initial"]["l1"][0], json!(1));
    assert!(rows(&doc).is_empty());

    apply_snap(
        &mut doc,
        json!({
            "type": "move_vertex_with_constraint", "featureId": "sk", "entityId": "l1",
            "vertexKey": "start", "to": [1, 2], "constraintKind": "coincident",
            "snapVertexId": "vertex:sk:p1:xy", "snapEntityRef": "entity:sk:l2",
        }),
    );
    assert_eq!(rows(&doc).len(), 1);
    assert_eq!(rows(&doc)[0]["b"], "$p1xy");

    // An explicit null is nullish: the entity ref behind it is the target.
    apply_snap(
        &mut doc,
        json!({
            "type": "move_vertex_with_constraint", "featureId": "sk", "entityId": "l1",
            "vertexKey": "end", "to": [10, 5], "constraintKind": "coincident",
            "snapVertexId": null, "snapEntityRef": "entity:sk:l2",
        }),
    );
    assert_eq!(rows(&doc).len(), 2);
    assert_eq!(rows(&doc)[1]["b"], "$l2");
}

#[test]
fn a_repeated_snapped_drop_moves_again_but_stores_one_row() {
    let mut doc = sample();
    let snap = |to: [f64; 2]| {
        json!({
            "type": "move_vertex_with_constraint", "featureId": "sk", "entityId": "l1",
            "vertexKey": "end", "to": to, "constraintKind": "coincident",
            "snapEntityRef": "entity:sk:l2",
        })
    };
    assert!(apply_snap(&mut doc, snap([10.0, 5.0])).is_empty());
    let warnings = apply_snap(&mut doc, snap([4.0, 5.0]));
    assert_eq!(rows(&doc).len(), 1);
    assert_eq!(warnings.len(), 1, "the duplicate is reported: {warnings:?}");
    assert_eq!(doc["features"][0]["initial"]["l1"], json!([0, 0, 4, 5]));
}

#[test]
fn a_snap_ref_that_is_not_a_selection_id_refuses_the_whole_release() {
    // An error, not a warning: the host discards the clone the drop was
    // written into, so a malformed snap leaves no half-applied release.
    let mutation: crate::mutations::PartMutation = serde_json::from_value(json!({
        "type": "move_vertex_with_constraint", "featureId": "sk", "entityId": "l1",
        "vertexKey": "end", "to": [20, 5], "constraintKind": "coincident",
        "snapEntityRef": "entity:sk",
    }))
    .expect("parses");
    let mut scratch = sample();
    let mut source = IdSource::new(7);
    let result = mutation.apply_with_ids(
        &mut scratch,
        &crate::mutations::PartContext::default(),
        &mut |bytes| source.mint(bytes),
    );
    assert!(result.is_err());
}

#[test]
fn an_unknown_payload_key_is_refused() {
    let parsed: Result<crate::mutations::PartMutation, _> = serde_json::from_value(json!({
        "type": "move_vertex_with_constraint", "featureId": "sk", "entityId": "l1",
        "vertexKey": "end", "to": [20, 5], "constraintKind": "coincident", "snap": "x",
    }));
    assert!(parsed.is_err());
}

#[test]
fn a_diameter_stores_its_linear_axis_and_the_row_round_trips() {
    use crate::doc::sketch_data::{LinearAxis, PartConstraint};
    let mut doc = sample();
    let mut add = ConstraintAdd::plain("diameter", targets(&["entity:sk:c1"]));
    add.value = Some(ConstraintValue::Number(6.0));
    add.linear_axis = Some(LinearAxis::Y);
    let (outcome, warnings) = run(&mut doc, add);
    assert_eq!(outcome, Outcome::Added);
    assert!(warnings.is_empty());
    let row = rows(&doc)[0].clone();
    assert_eq!(row["linear_axis"], "y");
    // The typed document reads the row and writes back the same fields (the
    // number spelling of `value` may differ, its meaning does not).
    let typed: PartConstraint = serde_json::from_value(row.clone()).expect("typed row");
    assert_eq!(typed.linear_axis, Some(LinearAxis::Y));
    let back = serde_json::to_value(&typed).unwrap();
    let keys = |v: &Value| {
        let mut k: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
        k.sort();
        k
    };
    assert_eq!(keys(&back), keys(&row));
    assert_eq!(back["linear_axis"], "y");
}

#[test]
fn add_constraint_stores_a_dimension_name_and_refuses_it_on_geometric_kinds() {
    let mut doc = sample();
    let mut add = ConstraintAdd::plain("length", targets(&["entity:sk:l1"]));
    add.value = Some(ConstraintValue::Number(10.0));
    add.name = Some("slot_len");
    let (outcome, warnings) = run(&mut doc, add);
    assert_eq!(outcome, Outcome::Added);
    assert!(warnings.is_empty());
    assert_eq!(rows(&doc)[0]["name"], "slot_len");

    let mut source = IdSource::new(1);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let mut env = AddEnv {
        brep_operands: &brep,
        mint: &mut mint,
        warnings: &mut warnings,
    };
    let mut horizontal = ConstraintAdd::plain("horizontal", targets(&["entity:sk:l1"]));
    horizontal.name = Some("bad");
    let error = add_constraint(&mut doc, "sk", horizontal, &mut env).unwrap_err();
    assert!(
        error.message.contains("cannot be named"),
        "{}",
        error.message
    );

    let mut colliding = ConstraintAdd::plain("radius", targets(&["entity:sk:c1"]));
    colliding.value = Some(ConstraintValue::Number(3.0));
    colliding.name = Some("slot_len");
    let error = add_constraint(&mut doc, "sk", colliding, &mut env).unwrap_err();
    assert_eq!(
        error.message,
        "A dimension named \"slot_len\" already exists."
    );
}

#[test]
fn a_radial_diameter_stores_no_linear_axis() {
    let mut doc = sample();
    let mut add = ConstraintAdd::plain("diameter", targets(&["entity:sk:c1"]));
    add.value = Some(ConstraintValue::Number(6.0));
    let (outcome, _) = run(&mut doc, add);
    assert_eq!(outcome, Outcome::Added);
    assert!(rows(&doc)[0].get("linear_axis").is_none());
}

#[test]
fn linear_axis_on_any_kind_but_a_diameter_is_an_error() {
    use crate::doc::sketch_data::LinearAxis;
    let mut doc = sample();
    let mut source = IdSource::new(1);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let mut env = AddEnv {
        brep_operands: &brep,
        mint: &mut mint,
        warnings: &mut warnings,
    };
    for kind in ["radius", "length"] {
        let target = if kind == "radius" {
            "entity:sk:c1"
        } else {
            "entity:sk:l1"
        };
        let mut add = ConstraintAdd::plain(kind, targets(&[target]));
        add.value = Some(ConstraintValue::Number(3.0));
        add.linear_axis = Some(LinearAxis::X);
        let error = add_constraint(&mut doc, "sk", add, &mut env).unwrap_err();
        assert!(
            error.message.contains("cannot take linear_axis"),
            "{kind}: {}",
            error.message
        );
    }
    assert!(rows(&doc).is_empty());
}

#[test]
fn linear_axis_on_an_arc_diameter_is_an_error() {
    use crate::doc::sketch_data::LinearAxis;
    let mut doc = sketch(
        json!([{ "id": "a1", "kind": "arc" }]),
        json!({ "a1": [0, 0, 5, 0, 90] }),
        json!([]),
    );
    let mut source = IdSource::new(1);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let mut env = AddEnv {
        brep_operands: &brep,
        mint: &mut mint,
        warnings: &mut warnings,
    };
    let mut add = ConstraintAdd::plain("diameter", targets(&["entity:sk:a1"]));
    add.value = Some(ConstraintValue::Number(10.0));
    add.linear_axis = Some(LinearAxis::X);
    let error = add_constraint(&mut doc, "sk", add, &mut env).unwrap_err();
    assert!(
        error.message.contains("linear_axis needs a circle"),
        "{}",
        error.message
    );
    assert!(rows(&doc).is_empty());
}

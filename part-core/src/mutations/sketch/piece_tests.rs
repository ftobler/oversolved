//! The piece rewrites (split, trim, extend, fillet) through the mutation
//! surface: the plans' refusals, the minted rows and the authored ties. The
//! TypeScript suites (`yamlMutations.{split,trim,extend}Entity.test.ts`,
//! `yamlMutations.filletCorners.test.ts`) run the same reducers through the
//! bridge; these pin what is subtle on this side of it.

use serde_json::{json, Value};

use crate::mutations::{PartContext, PartMutation};

use super::pieces::{arc_sweep, cut_entity, fmt6, piece_of_param};

fn apply(doc: &mut Value, mutation: Value) -> Value {
    let mutation: PartMutation = serde_json::from_value(mutation).expect("parses");
    let mut n = 0;
    mutation
        .apply_with_ids(doc, &PartContext::default(), &mut |_| {
            n += 1;
            format!("m{n}")
        })
        .expect("applies")
}

fn sketch(entities: Value, initial: Value, constraints: Value) -> Value {
    json!({ "features": [{
        "id": "s", "kind": "sketch",
        "entities": entities, "initial": initial, "constraints": constraints,
    }] })
}

fn feature(doc: &Value) -> &Value {
    &doc["features"][0]
}

fn kinds(doc: &Value) -> Vec<String> {
    feature(doc)["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["kind"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn fmt6_prints_what_to_precision_six_prints() {
    assert_eq!(fmt6(0.0), "0");
    assert_eq!(fmt6(1.0), "1");
    assert_eq!(fmt6(-2.5), "-2.5");
    assert_eq!(fmt6(1.234_567_8), "1.23457");
    assert_eq!(fmt6(999_999.5), "1000000");
    assert_eq!(fmt6(0.000_123_456_78), "0.000123457");
    assert_eq!(fmt6(1.0e-7), "1e-7");
    assert_eq!(fmt6(1.234_567e21), "1.23457e+21");
    // 1.234565e21 is stored just below the half, so it rounds down.
    assert_eq!(fmt6(1.234_565e21), "1.23456e+21");
    assert_eq!(fmt6(f64::NAN), "NaN");
    // Exactly half in the decimal expansion rounds up, as toPrecision picks
    // the larger of two equally near candidates.
    assert_eq!(fmt6(1.000_005), "1.00001");
}

#[test]
fn arc_sweep_keeps_a_nonzero_full_turn_and_the_cut_engine_refuses_ends() {
    assert_eq!(arc_sweep(0.0, 360.0), 360.0);
    assert_eq!(arc_sweep(0.0, 0.0), 0.0);
    assert_eq!(arc_sweep(350.0, 10.0), 20.0);
    assert!(cut_entity("line", &[0.0, 0.0, 10.0, 0.0], &[0.0]).is_none());
    assert!(cut_entity("line", &[0.0, 0.0, 10.0, 0.0], &[0.5, 0.5]).is_none());
    let pieces = cut_entity("circle", &[0.0, 0.0, 1.0], &[270.0, 90.0]).unwrap();
    assert_eq!(pieces[0].params, vec![0.0, 0.0, 1.0, 90.0, 270.0]);
    assert_eq!(pieces[1].params, vec![0.0, 0.0, 1.0, 270.0, 90.0]);
    // A circle's pieces start at the smallest cut and wrap through the seam.
    assert_eq!(
        piece_of_param("circle", &[0.0, 0.0, 1.0], &[90.0, 270.0], 0.0),
        1
    );
}

#[test]
fn a_split_line_keeps_its_id_mints_the_second_piece_and_ties_the_joint() {
    let mut doc = sketch(
        json!([{ "id": "l", "kind": "line" }]),
        json!({ "l": [0, 0, 10, 0] }),
        json!([{ "id": "c1", "kind": "length", "target": "$l", "value": 10 }]),
    );
    let report = apply(
        &mut doc,
        json!({ "type": "split_entity", "featureId": "s", "entityId": "l", "at": [[4, 0]] }),
    );
    assert_eq!(report, json!({ "warnings": [] }));
    let f = feature(&doc);
    assert_eq!(
        f["entities"],
        json!([{ "id": "l", "kind": "line" }, { "id": "m1", "kind": "line" }])
    );
    assert_eq!(f["initial"]["l"], json!([0, 0, 4, 0]));
    assert_eq!(f["initial"]["m1"], json!([4, 0, 10, 0]));
    // The length becomes the end-to-end distance across both pieces.
    let length = &f["constraints"][0];
    assert_eq!(length["kind"], "point_distance");
    assert_eq!(length["a"], "$lstart");
    assert_eq!(length["b"], "$m1end");
    assert!(length.get("target").is_none());
    assert_eq!(
        kinds(&doc),
        ["point_distance", "coincident", "colinear", "length"]
    );
}

#[test]
fn a_refused_split_reports_the_reason_and_leaves_the_document_untouched() {
    let mut doc = sketch(
        json!([{ "id": "l", "kind": "line" }]),
        json!({ "l": [0, 0, 10, 0] }),
        json!([]),
    );
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({ "type": "split_entity", "featureId": "s", "entityId": "l", "at": [[4, 0.5]] }),
    );
    assert_eq!(doc, before);
    let reason = "point 0 (4, 0.5) lies 0.5 from \"l\", beyond the pick tolerance 0.001";
    assert_eq!(report["refused"], reason);
    assert_eq!(
        report["warnings"],
        json!([{
            "message": "split_entity: refused, document left untouched",
            "detail": { "featureId": "s", "entityId": "l", "reason": reason },
        }]),
    );
}

#[test]
fn a_middle_trim_ties_both_new_ends_to_the_cutters_and_the_new_piece_to_the_carrier() {
    let mut doc = sketch(
        json!([
            { "id": "l", "kind": "line" },
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
        ]),
        json!({ "l": [0, 0, 10, 0], "a": [3, -1, 3, 1], "b": [7, -1, 7, 1] }),
        json!([]),
    );
    let report = apply(
        &mut doc,
        json!({
            "type": "trim_entity", "featureId": "s", "entityId": "l",
            "from": { "at": [3, 0], "by": "a" }, "to": { "at": [7, 0], "by": "b" },
        }),
    );
    assert_eq!(report, json!({ "warnings": [] }));
    let f = feature(&doc);
    assert_eq!(f["initial"]["l"], json!([0, 0, 3, 0]));
    assert_eq!(f["initial"]["m1"], json!([7, 0, 10, 0]));
    assert_eq!(kinds(&doc), ["coincident", "coincident", "colinear"]);
    assert_eq!(f["constraints"][0]["a"], "$lend");
    assert_eq!(f["constraints"][0]["b"], "$a");
    assert_eq!(f["constraints"][1]["a"], "$m1start");
    assert_eq!(f["constraints"][1]["b"], "$b");
}

#[test]
fn a_trim_with_no_cuts_deletes_the_entity() {
    let mut doc = sketch(
        json!([{ "id": "l", "kind": "line" }]),
        json!({ "l": [0, 0, 1, 0] }),
        json!([]),
    );
    apply(
        &mut doc,
        json!({ "type": "trim_entity", "featureId": "s", "entityId": "l", "from": null, "to": null }),
    );
    assert_eq!(feature(&doc)["entities"], json!([]));
}

#[test]
fn a_trim_payload_must_spell_both_cuts() {
    let missing = json!({ "type": "trim_entity", "featureId": "s", "entityId": "l", "from": null });
    assert!(serde_json::from_value::<PartMutation>(missing).is_err());
}

#[test]
fn an_extend_moves_only_the_end_and_ties_it_to_the_boundary_vertex() {
    let mut doc = sketch(
        json!([{ "id": "l", "kind": "line" }, { "id": "w", "kind": "line" }]),
        json!({ "l": [0, 0, 4, 0], "w": [10, 0, 10, 5] }),
        json!([
            { "id": "c1", "kind": "length", "target": "$l", "value": 4 },
            { "id": "c2", "kind": "horizontal", "target": "$l" },
        ]),
    );
    let report = apply(
        &mut doc,
        json!({
            "type": "extend_entity", "featureId": "s", "entityId": "l",
            "end": "end", "to": [10, 0], "by": "w",
        }),
    );
    assert_eq!(report, json!({ "warnings": [] }));
    let f = feature(&doc);
    assert_eq!(f["initial"]["l"], json!([0, 0, 10, 0]));
    // The length stated the old span and goes; the carrier relation stays.
    assert_eq!(kinds(&doc), ["horizontal", "coincident"]);
    assert_eq!(f["constraints"][1]["a"], "$lend");
    assert_eq!(f["constraints"][1]["b"], "$wstart");
}

#[test]
fn an_extend_behind_the_end_is_refused_by_name() {
    let mut doc = sketch(
        json!([{ "id": "l", "kind": "line" }, { "id": "w", "kind": "line" }]),
        json!({ "l": [0, 0, 4, 0], "w": [2, -1, 2, 1] }),
        json!([]),
    );
    let report = apply(
        &mut doc,
        json!({
            "type": "extend_entity", "featureId": "s", "entityId": "l",
            "end": "end", "to": [2, 0], "by": "w",
        }),
    );
    assert_eq!(
        report["refused"],
        "(2, 0) lies at or behind the end of \"l\"; extend moves the end outward",
    );
}

#[test]
fn a_fillet_trims_both_sides_mints_a_tangent_arc_and_dimensions_its_radius() {
    let mut doc = sketch(
        json!([{ "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }]),
        json!({ "a": [10, 0, 0, 0], "b": [0, 0, 0, 10] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "h", "kind": "horizontal", "target": "$a" },
            { "id": "v", "kind": "vertical", "target": "$b" },
        ]),
    );
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 2,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(report, json!({ "warnings": [] }));
    let f = feature(&doc);
    assert_eq!(f["initial"]["a"], json!([10, 0, 2, 0]));
    assert_eq!(f["initial"]["b"], json!([0, 2, 0, 10]));
    assert_eq!(f["entities"][2], json!({ "id": "m1", "kind": "arc" }));
    assert_eq!(f["initial"]["m1"], json!([2, 2, 2, 180, 270]));
    assert_eq!(
        kinds(&doc),
        [
            "horizontal",
            "vertical",
            "coincident",
            "coincident",
            "tangent",
            "tangent",
            "radius"
        ],
    );
}

#[test]
fn a_fillet_refuses_a_trimmed_side_with_an_expression_length() {
    let mut doc = sketch(
        json!([{ "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }]),
        json!({ "a": [10, 0, 0, 0], "b": [0, 0, 0, 10] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "d", "kind": "length", "target": "$a", "value": "width" },
        ]),
    );
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 2,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(
        report["refused"],
        "the trimmed side \"a\" carries length dimension \"d\" with the expression value \"width\"; the fillet cannot evaluate it, so edit or delete the dimension first",
    );
    // The refused step wrote nothing.
    assert_eq!(feature(&doc)["initial"]["a"], json!([10, 0, 0, 0]));
}

#[test]
fn a_fillet_too_large_for_its_side_is_refused_with_the_greatest_radius() {
    let mut doc = sketch(
        json!([{ "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }]),
        json!({ "a": [3, 0, 0, 0], "b": [0, 0, 0, 10] }),
        json!([]),
    );
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 5,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(
        report["refused"],
        "corner 0: radius 5 is too large for line \"a\"; the greatest radius is 3",
    );
    assert_eq!(
        report["warnings"][0]["detail"],
        json!({ "featureId": "s", "reason": report["refused"] })
    );
}

#[test]
fn a_missing_sketch_warns_and_writes_nothing() {
    let mut doc = json!({ "features": [] });
    let report = apply(
        &mut doc,
        json!({ "type": "split_entity", "featureId": "x", "entityId": "l", "at": [[0, 0]] }),
    );
    assert_eq!(
        report,
        json!({ "warnings": [{
            "message": "split_entity: feature id names no sketch",
            "detail": { "featureId": "x" },
        }] }),
    );
    assert!(!PartMutation::SplitEntity {
        feature_id: String::new(),
        entity_id: String::new(),
        at: Vec::new(),
    }
    .idempotent());
}

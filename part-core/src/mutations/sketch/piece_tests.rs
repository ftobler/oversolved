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
fn a_fillet_leaves_a_driven_length_on_a_trimmed_side_driven() {
    let mut doc = sketch(
        json!([{ "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }]),
        json!({ "a": [10, 0, 0, 0], "b": [0, 0, 0, 10] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "d", "kind": "length", "target": "$a", "value": 10, "driven": true },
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
    let constraints = f["constraints"].as_array().unwrap();
    let length = constraints
        .iter()
        .find(|c| c["kind"] == "length")
        .expect("the driven length survives");
    assert_eq!(length["id"], "d");
    assert_eq!(length["target"], "$a");
    assert_eq!(length["driven"], true);
    assert_eq!(
        constraints
            .iter()
            .filter(|c| c["kind"] == "length" || c["kind"] == "line_distance")
            .count(),
        1,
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

fn rect_corners() -> Value {
    json!([
        { "a": "b", "aVertex": "start", "b": "l", "bVertex": "end" },
        { "a": "b", "aVertex": "end", "b": "r", "bVertex": "start" },
        { "a": "r", "aVertex": "end", "b": "t", "bVertex": "start" },
        { "a": "t", "aVertex": "end", "b": "l", "bVertex": "start" },
    ])
}

fn count_kind(doc: &Value, kind: &str) -> usize {
    kinds(doc).iter().filter(|k| *k == kind).count()
}

#[test]
fn a_fillet_keeps_directions_the_surviving_equal_length_pairs_hold() {
    let mut doc = sketch(
        json!([
            { "id": "b", "kind": "line" },
            { "id": "r", "kind": "line" },
            { "id": "t", "kind": "line" },
            { "id": "l", "kind": "line" },
        ]),
        json!({
            "b": [0, 0, 40, 0],
            "r": [40, 0, 40, 30],
            "t": [40, 30, 0, 30],
            "l": [0, 30, 0, 0],
        }),
        json!([
            { "id": "k0", "kind": "coincident", "a": "$bstart", "b": "$lend" },
            { "id": "k1", "kind": "coincident", "a": "$bend", "b": "$rstart" },
            { "id": "k2", "kind": "coincident", "a": "$rend", "b": "$tstart" },
            { "id": "k3", "kind": "coincident", "a": "$tend", "b": "$lstart" },
            { "id": "e1", "kind": "equal_length", "a": "$b", "b": "$t" },
            { "id": "e2", "kind": "equal_length", "a": "$r", "b": "$l" },
            { "id": "h", "kind": "horizontal", "target": "$b" },
            { "id": "v", "kind": "vertical", "target": "$r" },
        ]),
    );
    apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 3, "corners": rect_corners() }),
    );
    assert_eq!(count_kind(&doc, "horizontal"), 1);
    assert_eq!(count_kind(&doc, "vertical"), 1);
    assert_eq!(count_kind(&doc, "equal_length"), 2);
    assert_eq!(count_kind(&doc, "angle"), 0);
}

#[test]
fn a_fillet_does_not_restate_directions_a_whole_line_distance_holds() {
    let mut doc = sketch(
        json!([
            { "id": "b", "kind": "line" },
            { "id": "r", "kind": "line" },
            { "id": "t", "kind": "line" },
            { "id": "l", "kind": "line" },
        ]),
        json!({
            "b": [0, 0, 40, 0],
            "r": [40, 0, 40, 30],
            "t": [40, 30, 0, 30],
            "l": [0, 30, 0, 0],
        }),
        json!([
            { "id": "k0", "kind": "coincident", "a": "$bstart", "b": "$lend" },
            { "id": "k1", "kind": "coincident", "a": "$bend", "b": "$rstart" },
            { "id": "k2", "kind": "coincident", "a": "$rend", "b": "$tstart" },
            { "id": "k3", "kind": "coincident", "a": "$tend", "b": "$lstart" },
            { "id": "h", "kind": "horizontal", "target": "$b" },
            { "id": "v", "kind": "vertical", "target": "$r" },
            { "id": "dh", "kind": "line_distance", "a": "$b", "b": "$t", "value": 30 },
            { "id": "dv", "kind": "line_distance", "a": "$r", "b": "$l", "value": 40 },
        ]),
    );
    apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 3, "corners": rect_corners() }),
    );
    assert_eq!(count_kind(&doc, "horizontal"), 1);
    assert_eq!(count_kind(&doc, "vertical"), 1);
    assert_eq!(count_kind(&doc, "angle"), 0);
}

#[test]
fn a_fillet_leaves_a_skewed_quads_directions_to_its_equal_length_pairs() {
    let mut doc = sketch(
        json!([
            { "id": "b", "kind": "line" },
            { "id": "r", "kind": "line" },
            { "id": "t", "kind": "line" },
            { "id": "l", "kind": "line" },
        ]),
        json!({
            "b": [0, 0, 40, 0],
            "r": [40, 0, 50, 17.320508075688773],
            "t": [50, 17.320508075688773, 10, 17.320508075688773],
            "l": [10, 17.320508075688773, 0, 0],
        }),
        json!([
            { "id": "k0", "kind": "coincident", "a": "$bstart", "b": "$lend" },
            { "id": "k1", "kind": "coincident", "a": "$bend", "b": "$rstart" },
            { "id": "k2", "kind": "coincident", "a": "$rend", "b": "$tstart" },
            { "id": "k3", "kind": "coincident", "a": "$tend", "b": "$lstart" },
            { "id": "h", "kind": "horizontal", "target": "$b" },
            { "id": "e1", "kind": "equal_length", "a": "$b", "b": "$t" },
            { "id": "e2", "kind": "equal_length", "a": "$r", "b": "$l" },
            { "id": "a1", "kind": "angle", "a": "$b", "b": "$r", "value": 60 },
            { "id": "lb", "kind": "length", "target": "$b", "value": 40 },
            { "id": "lr", "kind": "length", "target": "$r", "value": 20 },
        ]),
    );
    apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 3, "corners": rect_corners() }),
    );
    assert_eq!(count_kind(&doc, "angle"), 1);
    assert_eq!(count_kind(&doc, "horizontal"), 1);
    assert_eq!(count_kind(&doc, "equal_length"), 2);
}

#[test]
fn a_fillet_still_restates_a_corner_tied_only_to_a_free_line() {
    for (kind, linked) in [("parallel", "$fr"), ("line_distance", "$fr")] {
        let mut doc = sketch(
            json!([
                { "id": "a", "kind": "line" },
                { "id": "b", "kind": "line" },
                { "id": "fr", "kind": "line" },
            ]),
            json!({
                "a": [0, 0, 5, 8.660254037844387],
                "b": [5, 8.660254037844387, 13, 8.660254037844387],
                "fr": [12, 0, 17, 8.660254037844387],
            }),
            json!([
                { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
                { "id": "h", "kind": "horizontal", "target": "$b" },
                { "id": "tie", "kind": kind, "a": "$a", "b": linked, "value": 10 },
            ]),
        );
        apply(
            &mut doc,
            json!({
                "type": "fillet_corners", "featureId": "s", "radius": 1,
                "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
            }),
        );
        assert_eq!(count_kind(&doc, "angle"), 1, "{kind} to a free line");
    }
}

#[test]
fn a_fillet_still_states_the_angle_between_two_equal_length_free_sides() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
        ]),
        json!({
            "a": [0, 0, 5, 8.660254037844387],
            "b": [5, 8.660254037844387, 13, 8.660254037844387],
        }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "e", "kind": "equal_length", "a": "$a", "b": "$b" },
        ]),
    );
    apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 1,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(count_kind(&doc, "angle"), 1);
}

#[test]
fn a_fillet_states_the_angle_for_a_line_tied_only_by_equal_length() {
    let mut doc = sketch(
        json!([
            { "id": "h", "kind": "line" },
            { "id": "a", "kind": "line" },
        ]),
        json!({
            "h": [0, 0, 10, 0],
            "a": [10, 0, 15, 8.660254037844387],
        }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$hend", "b": "$astart" },
            { "id": "hh", "kind": "horizontal", "target": "$h" },
            { "id": "eq", "kind": "equal_length", "a": "$h", "b": "$a" },
        ]),
    );
    apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 1,
            "corners": [{ "a": "h", "aVertex": "end", "b": "a", "bVertex": "start" }],
        }),
    );
    assert_eq!(count_kind(&doc, "angle"), 1);
    assert_eq!(count_kind(&doc, "horizontal"), 1);
    assert_eq!(count_kind(&doc, "equal_length"), 1);
}

#[test]
fn a_two_point_horizontal_and_vertical_anchor_their_line() {
    let mut doc = sketch(
        json!([
            { "id": "b", "kind": "line" },
            { "id": "r", "kind": "line" },
            { "id": "t", "kind": "line" },
            { "id": "l", "kind": "line" },
        ]),
        json!({
            "b": [0, 0, 40, 0],
            "r": [40, 0, 40, 30],
            "t": [40, 30, 0, 30],
            "l": [0, 30, 0, 0],
        }),
        json!([
            { "id": "k0", "kind": "coincident", "a": "$bstart", "b": "$lend" },
            { "id": "k1", "kind": "coincident", "a": "$bend", "b": "$rstart" },
            { "id": "k2", "kind": "coincident", "a": "$rend", "b": "$tstart" },
            { "id": "k3", "kind": "coincident", "a": "$tend", "b": "$lstart" },
            { "id": "e1", "kind": "equal_length", "a": "$b", "b": "$t" },
            { "id": "e2", "kind": "equal_length", "a": "$r", "b": "$l" },
            { "id": "h", "kind": "horizontal", "a": "$bstart", "b": "$bend" },
            { "id": "v", "kind": "vertical", "a": "$rstart", "b": "$rend" },
        ]),
    );
    apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 3, "corners": rect_corners() }),
    );
    assert_eq!(count_kind(&doc, "horizontal"), 1);
    assert_eq!(count_kind(&doc, "vertical"), 1);
    assert_eq!(count_kind(&doc, "equal_length"), 2);
    assert_eq!(count_kind(&doc, "angle"), 0);
}

#[test]
fn a_fillet_ignores_a_driven_angle_when_deciding_a_corner_has_direction() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
        ]),
        json!({
            "a": [0, 0, 5, 8.660254037844387],
            "b": [5, 8.660254037844387, 13, 8.660254037844387],
        }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "driven_angle", "kind": "angle", "a": "$a", "b": "$b", "value": 60, "driven": true },
        ]),
    );
    apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 1,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(count_kind(&doc, "angle"), 2);
    let driving = feature(&doc)["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["kind"] == "angle" && c.get("driven").and_then(Value::as_bool) != Some(true))
        .count();
    assert_eq!(driving, 1);
}

#[test]
fn a_crossed_bow_tie_equal_lengths_do_not_imply_parallel_sides() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "c", "kind": "line" },
            { "id": "d", "kind": "line" },
        ]),
        json!({
            "a": [0, 0, 5, 0],
            "b": [5, 0, 5, 2.5],
            "c": [5, 2.5, 2, -1.5],
            "d": [2, -1.5, 0, 0],
        }),
        json!([
            { "id": "k0", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "k1", "kind": "coincident", "a": "$bend", "b": "$cstart" },
            { "id": "k2", "kind": "coincident", "a": "$cend", "b": "$dstart" },
            { "id": "k3", "kind": "coincident", "a": "$dend", "b": "$astart" },
            { "id": "e1", "kind": "equal_length", "a": "$a", "b": "$c" },
            { "id": "e2", "kind": "equal_length", "a": "$b", "b": "$d" },
            { "id": "ha", "kind": "horizontal", "target": "$a" },
            { "id": "vb", "kind": "vertical", "target": "$b" },
        ]),
    );
    apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 0.25,
            "corners": [
                { "a": "a", "aVertex": "end", "b": "b", "bVertex": "start", "side": "convex" },
                { "a": "b", "aVertex": "end", "b": "c", "bVertex": "start", "side": "convex" },
                { "a": "c", "aVertex": "end", "b": "d", "bVertex": "start", "side": "convex" },
                { "a": "d", "aVertex": "end", "b": "a", "bVertex": "start", "side": "convex" },
            ],
        }),
    );
    // Equal opposite pairs survive, but the crossed geometry is not a
    // parallelogram: the free corners keep the angle rows they need.
    assert_eq!(count_kind(&doc, "equal_length"), 2);
    assert_eq!(count_kind(&doc, "horizontal"), 1);
    assert_eq!(count_kind(&doc, "vertical"), 1);
    assert_eq!(count_kind(&doc, "angle"), 2);
}

#[test]
fn a_valueless_direction_row_does_not_suppress_a_corner_angle() {
    for kind in ["angle", "line_distance"] {
        let mut doc = sketch(
            json!([
                { "id": "a", "kind": "line" },
                { "id": "b", "kind": "line" },
            ]),
            json!({
                "a": [0, 0, 5, 8.660254037844387],
                "b": [5, 8.660254037844387, 13, 8.660254037844387],
            }),
            json!([
                { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
                { "id": "h", "kind": "horizontal", "target": "$b" },
                { "id": "tie", "kind": kind, "a": "$a", "b": "$b" },
            ]),
        );
        apply(
            &mut doc,
            json!({
                "type": "fillet_corners", "featureId": "s", "radius": 1,
                "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
            }),
        );
        let added = feature(&doc)["constraints"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["kind"] == "angle" && c.get("value").is_some())
            .count();
        assert_eq!(
            added, 1,
            "valueless {kind} must not suppress the corner angle"
        );
    }
}

fn centered_rect_doc(w: f64, h: f64) -> Value {
    let mut doc = json!({ "features": [{ "id": "s", "kind": "sketch", "entities": [], "initial": {}, "constraints": [] }] });
    apply(
        &mut doc,
        json!({
            "type": "add_center_rect", "featureId": "s", "center": [0, 0], "corner": [w / 2.0, h / 2.0],
            "centerRef": "@builtin_origin", "dimensions": true,
            "entityIds": ["la", "lb", "lc", "ld", "pc"],
        }),
    );
    doc
}

fn all_corners() -> Value {
    json!([
        { "a": "la", "aVertex": "end", "b": "lb", "bVertex": "start" },
        { "a": "lb", "aVertex": "end", "b": "lc", "bVertex": "start" },
        { "a": "lc", "aVertex": "end", "b": "ld", "bVertex": "start" },
        { "a": "ld", "aVertex": "end", "b": "la", "bVertex": "start" },
    ])
}

fn plain_square() -> Value {
    json!({ "features": [{ "id": "s", "kind": "sketch",
        "entities": [
            { "id": "la", "kind": "line" }, { "id": "lb", "kind": "line" },
            { "id": "lc", "kind": "line" }, { "id": "ld", "kind": "line" },
        ],
        "initial": {
            "la": [-5, -5, 5, -5], "lb": [5, -5, 5, 5],
            "lc": [5, 5, -5, 5], "ld": [-5, 5, -5, -5],
        },
        "constraints": [
            { "id": "k0", "kind": "coincident", "a": "$laend", "b": "$lbstart" },
            { "id": "k1", "kind": "coincident", "a": "$lbend", "b": "$lcstart" },
            { "id": "k2", "kind": "coincident", "a": "$lcend", "b": "$ldstart" },
            { "id": "k3", "kind": "coincident", "a": "$ldend", "b": "$lastart" },
        ],
    }] })
}

#[test]
fn a_fillet_that_uses_every_side_up_writes_one_circle_at_the_origin() {
    let mut doc = centered_rect_doc(10.0, 10.0);
    let report = apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 5, "corners": all_corners() }),
    );
    assert_eq!(report, json!({ "warnings": [] }));
    let f = feature(&doc);
    assert_eq!(
        f["entities"],
        json!([
            { "id": "pc", "kind": "point" },
            { "id": "m1", "kind": "circle" },
        ])
    );
    assert_eq!(f["initial"]["m1"], json!([0, 0, 5]));
    let constraints = f["constraints"].as_array().unwrap();
    assert_eq!(constraints.len(), 3);
    assert!(constraints
        .iter()
        .any(|c| c["kind"] == "radius" && c["target"] == "$m1" && c["value"] == 5));
    assert!(constraints
        .iter()
        .any(|c| c["kind"] == "coincident" && c["a"] == "$m1center" && c["b"] == "$pcxy"));
    assert!(!constraints
        .iter()
        .any(|c| c["kind"] == "midpoint" || c["kind"] == "length" || c["kind"] == "equal_length"));
}

#[test]
fn a_slot_fillet_deletes_the_short_sides_and_rewrites_its_midpoint() {
    let mut doc = centered_rect_doc(20.0, 10.0);
    apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 5, "corners": all_corners() }),
    );
    let f = feature(&doc);
    let entities = f["entities"].as_array().unwrap();
    let lines: Vec<&str> = entities
        .iter()
        .filter(|e| e["kind"] == "line")
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert_eq!(lines, vec!["la", "lc"]);
    let arcs: Vec<&Value> = entities.iter().filter(|e| e["kind"] == "arc").collect();
    assert_eq!(arcs.len(), 2);
    for arc in arcs {
        let p = &f["initial"][arc["id"].as_str().unwrap()];
        assert_eq!(p[2], json!(5));
        assert_eq!(p[4].as_f64().unwrap() - p[3].as_f64().unwrap(), 180.0);
    }
    let constraints = f["constraints"].as_array().unwrap();
    let midpoint = constraints
        .iter()
        .find(|c| c["kind"] == "midpoint")
        .unwrap();
    assert!(midpoint["point_a"].as_str().unwrap().ends_with("center"));
    assert!(midpoint["point_b"].as_str().unwrap().ends_with("center"));
    assert!(!constraints.iter().any(|c| c["kind"] == "equal_length"));
    assert!(constraints
        .iter()
        .any(|c| c["kind"] == "length" && c["value"] == 10));
    assert!(!constraints
        .iter()
        .any(|c| c["kind"] == "length" && c["value"] == 20));
}

#[test]
fn a_fillet_refuses_a_distance_dimension_on_a_deleted_side() {
    let mut doc = centered_rect_doc(10.0, 10.0);
    if let Some(constraints) = feature(&doc)["constraints"].as_array() {
        let _ = constraints;
    }
    let features = doc["features"][0].as_object_mut().unwrap();
    features
        .get_mut("constraints")
        .unwrap()
        .as_array_mut()
        .unwrap()
        .push(
            json!({ "id": "k_dist", "kind": "line_distance", "a": "$la", "b": "$lb", "value": 10 }),
        );
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 5, "corners": all_corners() }),
    );
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("\"k_dist\""), "{reason}");
    assert_eq!(doc, before);
}

#[test]
fn corners_rounded_one_after_the_other_extend_one_arc_into_the_circle() {
    let mut one_by_one = plain_square();
    let mut first_arc_id = None;
    for corner in all_corners().as_array().unwrap() {
        apply(
            &mut one_by_one,
            json!({
                "type": "fillet_corners", "featureId": "s", "radius": 5,
                "corners": [corner.clone()],
            }),
        );
        if first_arc_id.is_none() {
            first_arc_id = feature(&one_by_one)["entities"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["kind"] == "arc")
                .and_then(|row| row["id"].as_str())
                .map(str::to_string);
        }
    }
    let f = feature(&one_by_one);
    let entities = f["entities"].as_array().unwrap();
    assert_eq!(entities.len(), 1);
    assert_eq!(entities[0]["kind"], "circle");
    let circle_id = entities[0]["id"].as_str().unwrap();
    assert_eq!(Some(circle_id), first_arc_id.as_deref());
    assert_eq!(f["initial"][circle_id], json!([0, 0, 5]));
    let constraints = f["constraints"].as_array().unwrap();
    assert_eq!(constraints.len(), 1);
    assert_eq!(constraints[0]["kind"], "radius");

    let mut two_by_two = plain_square();
    for pair in [
        vec![
            json!({ "a": "la", "aVertex": "end", "b": "lb", "bVertex": "start" }),
            json!({ "a": "lc", "aVertex": "end", "b": "ld", "bVertex": "start" }),
        ],
        vec![
            json!({ "a": "lb", "aVertex": "end", "b": "lc", "bVertex": "start" }),
            json!({ "a": "ld", "aVertex": "end", "b": "la", "bVertex": "start" }),
        ],
    ] {
        apply(
            &mut two_by_two,
            json!({ "type": "fillet_corners", "featureId": "s", "radius": 5, "corners": pair }),
        );
    }
    let f = feature(&two_by_two);
    let entities = f["entities"].as_array().unwrap();
    assert_eq!(entities.len(), 1);
    assert_eq!(entities[0]["kind"], "circle");
    let circle_id = entities[0]["id"].as_str().unwrap();
    assert_eq!(f["initial"][circle_id], json!([0, 0, 5]));
}

#[test]
fn a_fillet_accepts_the_merge_tolerance_around_the_equal_radius_limit() {
    for (radius, expected_circle) in [(4.999999, true), (4.99, false)] {
        let mut doc = centered_rect_doc(10.0, 10.0);
        apply(
            &mut doc,
            json!({ "type": "fillet_corners", "featureId": "s", "radius": radius, "corners": all_corners() }),
        );
        let entities = feature(&doc)["entities"].as_array().unwrap();
        let circles = entities
            .iter()
            .filter(|row| row["kind"] == "circle")
            .count();
        assert_eq!(circles == 1, expected_circle, "radius {radius}");
        if !expected_circle {
            assert_eq!(
                entities.iter().filter(|row| row["kind"] == "line").count(),
                4
            );
            assert_eq!(
                entities.iter().filter(|row| row["kind"] == "arc").count(),
                4
            );
        }
    }
    let mut doc = centered_rect_doc(10.0, 10.0);
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 5.1, "corners": all_corners() }),
    );
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("greatest radius is 5"), "{reason}");
    assert_eq!(doc, before);
}

#[test]
fn one_corner_at_radius_ten_deletes_both_its_sides() {
    let mut doc = plain_square();
    apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 10,
            "corners": [{ "a": "la", "aVertex": "end", "b": "lb", "bVertex": "start" }],
        }),
    );
    let f = feature(&doc);
    let entities = f["entities"].as_array().unwrap();
    let lines: Vec<&str> = entities
        .iter()
        .filter(|row| row["kind"] == "line")
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    assert_eq!(lines, vec!["lc", "ld"]);
    let arc = entities.iter().find(|row| row["kind"] == "arc").unwrap();
    let params = &f["initial"][arc["id"].as_str().unwrap()];
    assert_eq!(params[2], json!(10));
    assert_eq!(
        params[4].as_f64().unwrap() - params[3].as_f64().unwrap(),
        90.0
    );
    // The arc takes over the untouched corners without a tangent there.
    let constraints = f["constraints"].as_array().unwrap();
    assert!(!constraints.iter().any(|row| row["kind"] == "tangent"));
}

#[test]
fn a_z_shape_keeps_both_arcs_with_a_tangent_between_them() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "c", "kind": "line" },
        ]),
        json!({ "a": [0, -5, 0, 0], "b": [0, 0, 4, 0], "c": [4, 0, 4, 5] }),
        json!([
            { "id": "k1", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "k2", "kind": "coincident", "a": "$bend", "b": "$cstart" },
        ]),
    );
    apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 2,
            "corners": [
                { "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" },
                { "a": "b", "aVertex": "end", "b": "c", "bVertex": "start" },
            ],
        }),
    );
    let f = feature(&doc);
    let arc_ids: Vec<&str> = f["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["kind"] == "arc")
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    assert_eq!(arc_ids.len(), 2);
    let ref_is_arc = |text: Option<&str>| {
        text.is_some_and(|text| {
            let bare = text.strip_prefix('$').unwrap_or(text);
            arc_ids.iter().any(|id| {
                bare == *id
                    || bare.starts_with(&format!("{id}start"))
                    || bare.starts_with(&format!("{id}end"))
            })
        })
    };
    let arc_tangent = f["constraints"].as_array().unwrap().iter().any(|row| {
        row["kind"] == "tangent" && ref_is_arc(row["a"].as_str()) && ref_is_arc(row["b"].as_str())
    });
    assert!(arc_tangent);
    let arc_coincident = f["constraints"].as_array().unwrap().iter().any(|row| {
        row["kind"] == "coincident"
            && ref_is_arc(row["a"].as_str())
            && ref_is_arc(row["b"].as_str())
    });
    assert!(arc_coincident);
}

#[test]
fn a_hexagon_at_its_inner_radius_becomes_one_circle() {
    let mut doc = json!({ "features": [{ "id": "s", "kind": "sketch",
        "entities": [], "initial": {}, "constraints": [] }] });
    apply(
        &mut doc,
        json!({
            "type": "add_ngon", "featureId": "s", "center": [0, 0], "corner": [6, 0],
            "sides": 6, "centerRef": "@builtin_origin", "dimensions": true,
            "entityIds": ["l0", "l1", "l2", "l3", "l4", "l5", "cc"],
        }),
    );
    let inradius = 6.0 * (std::f64::consts::PI / 6.0).cos();
    let corners: Vec<Value> = (0..6)
        .map(|i| {
            json!({
                "a": format!("l{}", (i + 5) % 6), "aVertex": "end",
                "b": format!("l{i}"), "bVertex": "start",
            })
        })
        .collect();
    apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": inradius, "corners": corners }),
    );
    let f = feature(&doc);
    let entities = f["entities"].as_array().unwrap();
    assert!(!entities
        .iter()
        .any(|row| row["kind"] == "line" || row["kind"] == "arc"));
    let circles: Vec<&Value> = entities
        .iter()
        .filter(|row| row["kind"] == "circle")
        .collect();
    assert_eq!(circles.len(), 2);
    let fillet_circle = circles
        .iter()
        .find(|row| row.get("construction") != Some(&json!(true)))
        .unwrap();
    let fillet_id = fillet_circle["id"].as_str().unwrap();
    let params = &f["initial"][fillet_id];
    assert!((params[2].as_f64().unwrap() - inradius).abs() < 1e-4);
    let constraints = f["constraints"].as_array().unwrap();
    assert!(!constraints.iter().any(|row| row["kind"] == "ngon"));
    assert!(constraints.iter().any(|row| {
        row["kind"] == "concentric"
            && ["a", "b"].iter().all(|field| {
                let text = row[*field].as_str().unwrap_or("");
                text == "$cc" || text == format!("${fillet_id}")
            })
    }));
}

#[test]
fn a_fillet_refuses_an_ngon_it_cannot_carry_the_circle_placement_for() {
    let mut doc = json!({ "features": [{ "id": "s", "kind": "sketch",
        "entities": [], "initial": {}, "constraints": [] }] });
    apply(
        &mut doc,
        json!({
            "type": "add_ngon", "featureId": "s", "center": [0, 0], "corner": [6, 0],
            "sides": 6, "centerRef": "@builtin_origin", "dimensions": true,
            "entityIds": ["l0", "l1", "l2", "l3", "l4", "l5", "cc"],
        }),
    );
    let inradius = 6.0 * (std::f64::consts::PI / 6.0).cos();
    let corners: Vec<Value> = (0..6)
        .map(|i| {
            json!({
                "a": format!("l{}", (i + 5) % 6), "aVertex": "end",
                "b": format!("l{i}"), "bVertex": "start",
            })
        })
        .collect();
    let ngon_id = feature(&doc)["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["kind"] == "ngon")
        .map(|row| row["id"].as_str().unwrap().to_string())
        .unwrap();
    if let Some(constraints) = doc["features"][0]["constraints"].as_array_mut() {
        for row in constraints {
            if row["kind"] == "ngon" {
                row.as_object_mut().unwrap().remove("circle");
            }
        }
    }
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": inradius, "corners": corners }),
    );
    let reason = report["refused"].as_str().unwrap_or("");
    assert!(reason.contains(&format!("\"{ngon_id}\"")), "{reason}");
    assert!(reason.contains("ngon"), "{reason}");
    assert_eq!(doc, before);
}

fn center_rect_doc(width: f64, height: f64) -> Value {
    let mut doc = sketch(json!([]), json!({}), json!([]));
    let report = apply(
        &mut doc,
        json!({
            "type": "add_center_rect", "featureId": "s", "center": [0, 0],
            "corner": [width / 2.0, height / 2.0], "centerRef": "@builtin_origin",
            "entityIds": ["b", "r", "t", "l", "p"], "dimensions": true,
        }),
    );
    assert_eq!(report, json!({ "warnings": [] }));
    doc
}

fn rect_corner(name: &str) -> Value {
    match name {
        "bl" => json!({ "a": "b", "aVertex": "start", "b": "l", "bVertex": "end" }),
        "br" => json!({ "a": "b", "aVertex": "end", "b": "r", "bVertex": "start" }),
        "tr" => json!({ "a": "r", "aVertex": "end", "b": "t", "bVertex": "start" }),
        "tl" => json!({ "a": "t", "aVertex": "end", "b": "l", "bVertex": "start" }),
        other => panic!("unknown corner {other}"),
    }
}

fn rect_fillet(doc: &mut Value, corners: &[&str]) -> Value {
    let picks: Vec<Value> = corners.iter().map(|name| rect_corner(name)).collect();
    apply(
        doc,
        json!({ "type": "fillet_corners", "featureId": "s", "radius": 2, "corners": picks }),
    )
}

fn constraints_of_kind<'a>(doc: &'a Value, kind: &str) -> Vec<&'a Value> {
    feature(doc)["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["kind"] == kind)
        .collect()
}

#[test]
fn a_single_trimmed_centre_rect_corner_rewrites_the_midpoint_diagonal() {
    let mut doc = center_rect_doc(10.0, 10.0);
    let report = rect_fillet(&mut doc, &["bl"]);
    assert_eq!(report, json!({ "warnings": [] }));
    let f = feature(&doc);
    // The trimmed corner moves along its two sides; the opposite corner stays.
    assert_eq!(f["initial"]["b"], json!([-3, -5, 5, -5]));
    assert_eq!(f["initial"]["l"], json!([-5, 5, -5, -3]));
    let midpoints = constraints_of_kind(&doc, "midpoint");
    assert_eq!(midpoints.len(), 1);
    assert_eq!(midpoints[0]["point_a"], "$bend");
    assert_eq!(midpoints[0]["point_b"], "$tend");
    assert_eq!(midpoints[0]["point"], "$pxy");
    assert!(constraints_of_kind(&doc, "line_distance")
        .iter()
        .all(|c| c["a"] != "$pxy" && c["b"] != "$pxy"));
}

#[test]
fn every_centre_rect_corner_subset_keeps_the_midpoint_valid() {
    let corner_names = ["bl", "br", "tr", "tl"];
    for (width, height) in [(10.0, 10.0), (12.0, 6.0), (6.0, 12.0)] {
        for mask in 1u8..16 {
            let selected: Vec<&str> = corner_names
                .iter()
                .enumerate()
                .filter(|(index, _)| mask & (1 << index) != 0)
                .map(|(_, name)| *name)
                .collect();
            let mut doc = center_rect_doc(width, height);
            let report = rect_fillet(&mut doc, &selected);
            assert_eq!(
                report,
                json!({ "warnings": [] }),
                "corners {selected:?} at {width}x{height}"
            );
            let bl = mask & 1 != 0;
            let br = mask & 2 != 0;
            let tr = mask & 4 != 0;
            let tl = mask & 8 != 0;
            let midpoints = constraints_of_kind(&doc, "midpoint");
            let p_distances: Vec<&Value> = constraints_of_kind(&doc, "line_distance")
                .into_iter()
                .filter(|c| c["a"] == "$pxy" || c["b"] == "$pxy")
                .collect();
            if bl == tr {
                assert_eq!(midpoints.len(), 1, "corners {selected:?}");
                assert_eq!(midpoints[0]["point_a"], "$bstart");
                assert_eq!(midpoints[0]["point_b"], "$tstart");
                assert!(p_distances.is_empty());
            } else if br == tl {
                assert_eq!(midpoints.len(), 1, "corners {selected:?}");
                assert_eq!(midpoints[0]["point_a"], "$bend");
                assert_eq!(midpoints[0]["point_b"], "$tend");
                assert!(p_distances.is_empty());
            } else {
                assert!(midpoints.is_empty(), "corners {selected:?}");
                assert_eq!(p_distances.len(), 2, "corners {selected:?}");
                let mut values: Vec<f64> = p_distances
                    .iter()
                    .map(|c| c["value"].as_f64().unwrap())
                    .collect();
                values.sort_by(|a, b| a.total_cmp(b));
                let mut expected = vec![width / 2.0, height / 2.0];
                expected.sort_by(|a, b| a.total_cmp(b));
                assert_eq!(values, expected, "corners {selected:?}");
            }
        }
    }
}

#[test]
fn a_fillet_refuses_a_line_midpoint_on_a_trimmed_side() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "p", "kind": "point" },
        ]),
        json!({ "a": [0, 0, 10, 0], "b": [10, 0, 10, 10], "p": [5, 0] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "mid", "kind": "midpoint", "line": "$a", "point": "$pxy" },
        ]),
    );
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 2,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(doc, before);
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("constraint \"mid\""), "{reason}");
    assert!(reason.contains("midpoint"), "{reason}");
    assert!(reason.contains("\"a:end\""), "{reason}");
}

#[test]
fn a_fillet_refuses_a_two_point_axis_row_whose_endpoint_moved_off_it() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "q", "kind": "point" },
        ]),
        json!({ "a": [0, 0, 10, 0], "b": [10, 0, 10, 10], "q": [10, 5] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "v_off", "kind": "vertical", "a": "$aend", "b": "$qxy" },
        ]),
    );
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 2,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("constraint \"v_off\""), "{reason}");
    assert!(reason.contains("vertical"), "{reason}");
    assert!(reason.contains("\"a:end\""), "{reason}");
}

#[test]
fn a_fillet_keeps_a_two_point_axis_row_that_still_holds() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "q", "kind": "point" },
        ]),
        json!({ "a": [0, 0, 10, 0], "b": [10, 0, 10, 10], "q": [0, 0] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "h_ok", "kind": "horizontal", "a": "$aend", "b": "$qxy" },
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
    assert!(kinds(&doc).contains(&"horizontal".to_string()));
}

#[test]
fn a_fillet_refuses_a_point_on_line_naming_a_trimmed_endpoint() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "c", "kind": "line" },
        ]),
        json!({
            "a": [0, 0, 10, 0], "b": [10, 0, 10, 10],
            "c": [10, -5, 10, 5],
        }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "col", "kind": "colinear", "a": "$aend", "b": "$c" },
        ]),
    );
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 2,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(doc, before);
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("constraint \"col\""), "{reason}");
    assert!(reason.contains("colinear"), "{reason}");
    assert!(reason.contains("\"a:end\""), "{reason}");
}

#[test]
fn a_fillet_keeps_a_coincident_on_a_trimmed_endpoint_that_still_holds() {
    let mut doc = sketch(
        json!([{ "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }]),
        json!({ "a": [0, 0, 10, 0], "b": [10, 0, 10, 10] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            {
                "id": "c_keep", "kind": "coincident",
                "a": { "entity": "a", "point": "end" }, "b": "$a",
            },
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
    assert!(feature(&doc)["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["id"] == "c_keep"));
}

#[test]
fn a_fillet_refuses_a_coincident_on_a_trimmed_endpoint_that_no_longer_holds() {
    let mut doc = sketch(
        json!([{ "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }]),
        json!({ "a": [0, 0, 10, 0], "b": [10, 0, 10, 10] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            {
                "id": "c_bad", "kind": "coincident",
                "a": { "entity": "a", "point": "end" }, "b": "$b",
            },
        ]),
    );
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 2,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(doc, before);
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("constraint \"c_bad\""), "{reason}");
    assert!(reason.contains("coincident"), "{reason}");
    assert!(reason.contains("\"a:end\""), "{reason}");
}

#[test]
fn a_fillet_keeps_a_dock_whose_point_is_not_trimmed() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "p", "kind": "point" },
        ]),
        json!({ "a": [0, 0, 10, 0], "b": [10, 0, 10, 10], "p": [0, 0] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "d_keep", "kind": "dock", "point": "$pxy", "host": "j" },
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
    assert!(feature(&doc)["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["id"] == "d_keep"));
}

#[test]
fn a_fillet_refuses_a_dock_pointed_at_a_trimmed_endpoint() {
    let mut doc = sketch(
        json!([{ "id": "a", "kind": "line" }, { "id": "b", "kind": "line" }]),
        json!({ "a": [0, 0, 10, 0], "b": [10, 0, 10, 10] }),
        json!([
            { "id": "j", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "d_bad", "kind": "dock", "point": "$aend", "host": "j" },
        ]),
    );
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 2,
            "corners": [{ "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" }],
        }),
    );
    assert_eq!(doc, before);
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("constraint \"d_bad\""), "{reason}");
    assert!(reason.contains("dock"), "{reason}");
    assert!(reason.contains("\"a:end\""), "{reason}");
}

#[test]
fn a_fillet_refuses_a_driving_dock_that_names_a_deleted_side() {
    let mut doc = sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "c", "kind": "line" },
        ]),
        json!({
            "a": [0, -5, 0, 0], "b": [0, 0, 2, 0], "c": [2, 0, 2, 5],
        }),
        json!([
            { "id": "j1", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "j2", "kind": "coincident", "a": "$bend", "b": "$cstart" },
            { "id": "d_del", "kind": "dock", "point": "$b", "host": "j1" },
        ]),
    );
    let before = doc.clone();
    let report = apply(
        &mut doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 1,
            "corners": [
                { "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" },
                { "a": "b", "aVertex": "end", "b": "c", "bVertex": "start" },
            ],
        }),
    );
    assert_eq!(doc, before);
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("\"d_del\""), "{reason}");
    assert!(reason.contains("dock"), "{reason}");
}

fn short_middle_line_doc(extra: Value) -> Value {
    sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "c", "kind": "line" },
            { "id": "k", "kind": "circle" },
        ]),
        json!({
            "a": [0, -5, 0, 0], "b": [0, 0, 2, 0], "c": [2, 0, 2, 5],
            "k": [0, 0, 1],
        }),
        json!([
            { "id": "j1", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "j2", "kind": "coincident", "a": "$bend", "b": "$cstart" },
            extra,
        ]),
    )
}

fn fillet_short_middle_line(doc: &mut Value) -> Value {
    apply(
        doc,
        json!({
            "type": "fillet_corners", "featureId": "s", "radius": 1,
            "corners": [
                { "a": "a", "aVertex": "end", "b": "b", "bVertex": "start" },
                { "a": "b", "aVertex": "end", "b": "c", "bVertex": "start" },
            ],
        }),
    )
}

#[test]
fn a_fillet_drops_a_driving_angle_on_a_deleted_side() {
    let mut doc = short_middle_line_doc(
        json!({ "id": "ang", "kind": "angle", "a": "$a", "b": "$b", "value": 90 }),
    );
    let report = fillet_short_middle_line(&mut doc);
    assert_eq!(report, json!({ "warnings": [] }));
    assert!(!feature(&doc)["constraints"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == "ang"));
}

#[test]
fn a_fillet_refuses_driving_concentric_and_drops_a_driven_deleted_side_row() {
    let mut driving =
        short_middle_line_doc(json!({ "id": "conc", "kind": "concentric", "a": "$b", "b": "$k" }));
    let before = driving.clone();
    let report = fillet_short_middle_line(&mut driving);
    assert_eq!(driving, before);
    let reason = report["refused"].as_str().unwrap();
    assert!(reason.contains("\"conc\""), "{reason}");
    assert!(reason.contains("concentric"), "{reason}");

    let mut driven = short_middle_line_doc(
        json!({ "id": "dd", "kind": "line_distance", "a": "$b", "b": "$aend", "value": 1, "sign": 1, "driven": true }),
    );
    if let Some(constraints) = driven["features"][0]["constraints"].as_array_mut() {
        constraints.push(
            json!({ "id": "cd", "kind": "concentric", "a": "$b", "b": "$k", "driven": true }),
        );
    }
    let report = fillet_short_middle_line(&mut driven);
    assert_eq!(report, json!({ "warnings": [] }));
    let constraints = feature(&driven)["constraints"].as_array().unwrap();
    assert!(!constraints.iter().any(|row| row["id"] == "dd"));
    assert!(!constraints.iter().any(|row| row["id"] == "cd"));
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

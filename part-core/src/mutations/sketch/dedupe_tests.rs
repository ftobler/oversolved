//! Merging duplicate elements case by case. `r` is always the element that
//! goes and `k` the equal one that stays; that nothing moves is proven with the
//! real solver in `app/src/kernel/features/__tests__/sketchDuplicatesReal.test.ts`.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::dangling::remove_dangling_content;
use super::dedupe::DuplicateElement;
use crate::mutations::{DanglingContent, PartMutation};

fn doc_of(kind: &str, params: Value, constraints: Value) -> Value {
    json!({
        "version": 12,
        "kind": "part",
        "features": [{
            "id": "sk1",
            "kind": "sketch",
            "entities": [
                { "id": "k", "kind": kind }, { "id": "r", "kind": kind },
                { "id": "m", "kind": "line" }, { "id": "n", "kind": "line" },
                { "id": "p", "kind": "point" },
            ],
            "initial": {
                "k": params, "r": params, "m": [0, 5, 10, 5], "n": [0, 9, 10, 9], "p": [3, 3],
            },
            "constraints": constraints,
        }],
    })
}

fn lines(constraints: Value) -> Value {
    doc_of("line", json!([0, 0, 10, 0]), constraints)
}

fn cleaned(mut doc: Value, turn: u8, constraints: &[&str]) -> Value {
    clean(&mut doc, &[("r", "k", turn)], constraints);
    doc
}

fn clean(doc: &mut Value, pairs: &[(&str, &str, u8)], constraints: &[&str]) {
    let pair = |(remove, keep, turn): &(&str, &str, u8)| DuplicateElement {
        remove: (*remove).to_string(),
        keep: (*keep).to_string(),
        turn: *turn,
    };
    let plan = DanglingContent {
        projections: Vec::new(),
        constraints: constraints.iter().map(|id| (*id).to_string()).collect(),
        duplicates: Some(pairs.iter().map(pair).collect()),
        ..Default::default()
    };
    remove_dangling_content(doc, &BTreeMap::from([("sk1".to_string(), plan)]));
}

fn constraints(doc: &Value) -> Value {
    doc["features"][0]["constraints"].clone()
}

fn has_entity(doc: &Value, id: &str) -> bool {
    let rows = doc["features"][0]["entities"].as_array().expect("rows");
    rows.iter().any(|row| row["id"] == id)
}

/// The rows after a merge of two copies that both go away and stay as expected.
#[track_caller]
fn assert_moved(before: Value, turn: u8, after: Value) {
    let doc = cleaned(lines(before), turn, &[]);
    assert!(!has_entity(&doc, "r") && has_entity(&doc, "k"));
    assert!(doc["features"][0]["initial"].get("r").is_none());
    assert_eq!(constraints(&doc), after);
}

#[test]
fn refs_move_for_whole_elements_and_every_field() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "horizontal", "target": "$r" },
            { "id": "c2", "kind": "parallel", "a": "$m", "b": "$r" },
            { "id": "c3", "kind": "midpoint", "line": "$r", "point": "$pxy" },
            { "id": "c4", "kind": "midpoint", "point_a": "$rstart", "point_b": "$mend", "point": "$pxy" },
            { "id": "c5", "kind": "tangent", "line": "$r", "arc": "$m" },
            { "id": "c6", "kind": "ngon", "refs": ["$m", "$n"], "circle": "$r" },
            { "id": "c7", "kind": "coincident", "a": { "entity": "r", "point": "end" }, "b": "$pxy" },
        ]),
        0,
        json!([
            { "id": "c1", "kind": "horizontal", "target": "$k" },
            { "id": "c2", "kind": "parallel", "a": "$m", "b": "$k" },
            { "id": "c3", "kind": "midpoint", "line": "$k", "point": "$pxy" },
            { "id": "c4", "kind": "midpoint", "point_a": "$kstart", "point_b": "$mend", "point": "$pxy" },
            { "id": "c5", "kind": "tangent", "line": "$k", "arc": "$m" },
            { "id": "c6", "kind": "ngon", "refs": ["$m", "$n"], "circle": "$k" },
            { "id": "c7", "kind": "coincident", "a": "$kend", "b": "$pxy" },
        ]),
    );
}

#[test]
fn every_point_key_moves_to_the_same_place() {
    let fit = json!([0, 0, 1, 2, 3, 3, 5, 2, 7, 0]);
    let cases: [(&str, Value, u8, &str, &str); 17] = [
        ("line", json!([0, 0, 10, 0]), 0, "start", "start"),
        ("line", json!([0, 0, 10, 0]), 2, "start", "end"),
        ("line", json!([0, 0, 10, 0]), 2, "end", "start"),
        ("arc", json!([0, 0, 5, 0, 90]), 0, "center", "center"),
        ("spline", json!([0, 0, 1, 1, 2, 1, 3, 0]), 2, "c1", "c2"),
        ("spline", json!([0, 0, 1, 1, 2, 1, 3, 0]), 2, "c2", "c1"),
        ("fit_spline", fit.clone(), 0, "fit1", "fit1"),
        ("fit_spline", fit.clone(), 2, "fit1", "fit3"),
        ("fit_spline", fit.clone(), 2, "fit2", "fit2"),
        ("fit_spline", fit, 2, "end", "start"),
        ("ellipse", json!([0, 0, 5, 5, 0]), 2, "major1", "major2"),
        ("ellipse", json!([0, 0, 5, 5, 0]), 2, "minor2", "minor1"),
        ("ellipse", json!([0, 0, 5, 5, 0]), 1, "major1", "minor1"),
        ("ellipse", json!([0, 0, 5, 5, 0]), 1, "minor2", "major1"),
        ("ellipse", json!([0, 0, 5, 5, 0]), 3, "major1", "minor2"),
        ("ellipse", json!([0, 0, 5, 5, 0]), 3, "center", "center"),
        ("circle", json!([0, 0, 5]), 0, "center", "center"),
    ];
    for (kind, params, turn, from, to) in cases {
        let row = |at: String| json!([{ "id": "c", "kind": "coincident", "a": at, "b": "$pxy" }]);
        let doc = cleaned(doc_of(kind, params, row(format!("$r{from}"))), turn, &[]);
        assert_eq!(
            constraints(&doc),
            row(format!("$k{to}")),
            "{kind} {turn} {from}"
        );
    }
}

#[test]
fn a_curve_taken_for_its_start_names_the_other_end_when_reversed() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "point_distance", "a": "$r", "b": "$pxy", "value": 4 },
            { "id": "c2", "kind": "horizontal", "target": "$r" },
        ]),
        2,
        json!([
            { "id": "c1", "kind": "point_distance", "a": "$kend", "b": "$pxy", "value": 4 },
            { "id": "c2", "kind": "horizontal", "target": "$k" },
        ]),
    );
}

#[test]
fn an_angle_on_a_reversed_line_keeps_its_number_and_names_the_other_wedge() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "angle", "a": "$r", "b": "$m", "value": 30, "sign": 1 },
            { "id": "c2", "kind": "angle", "a": "$n", "b": "$r", "value": 30, "supplement": true },
        ]),
        2,
        json!([
            { "id": "c1", "kind": "angle", "a": "$k", "b": "$m", "value": 30, "sign": -1, "supplement": true },
            { "id": "c2", "kind": "angle", "a": "$n", "b": "$k", "value": 30 },
        ]),
    );
}

#[test]
fn a_distance_from_a_reversed_line_measures_on_its_other_side() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "line_distance", "a": "$r", "b": "$m", "value": 5 },
            { "id": "c2", "kind": "line_distance", "a": "$r", "b": "$n", "value": 9, "sign": -1 },
            { "id": "c3", "kind": "line_distance", "a": "$m", "b": "$r", "value": 5, "sign": -1 },
        ]),
        2,
        json!([
            { "id": "c1", "kind": "line_distance", "a": "$k", "b": "$m", "value": 5, "sign": -1 },
            { "id": "c2", "kind": "line_distance", "a": "$k", "b": "$n", "value": 9, "sign": 1 },
            { "id": "c3", "kind": "line_distance", "a": "$m", "b": "$k", "value": 5, "sign": -1 },
        ]),
    );
}

#[test]
fn rows_between_the_two_copies_go() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "coincident", "a": "$rstart", "b": "$kstart" },
            { "id": "c2", "kind": "coincident", "a": "$rend", "b": "$k" },
            { "id": "c3", "kind": "parallel", "a": "$k", "b": "$r" },
            { "id": "c4", "kind": "equal_length", "a": "$r", "b": "$k" },
            { "id": "c5", "kind": "line_distance", "a": "$k", "b": "$r", "value": 0 },
            // This one says how long the line is.
            { "id": "c6", "kind": "point_distance", "a": "$kstart", "b": "$rend", "value": 10 },
        ]),
        0,
        json!([
            { "id": "c6", "kind": "point_distance", "a": "$kstart", "b": "$kend", "value": 10 },
        ]),
    );
}

#[test]
fn a_named_dimension_between_the_two_copies_stays() {
    let row = |b: &str| json!([{ "id": "c1", "kind": "line_distance", "name": "gap", "a": "$k", "b": b, "value": 0 }]);
    assert_moved(row("$r"), 0, row("$k"));
}

#[test]
fn a_row_that_became_a_copy_goes_and_an_old_copy_is_not_touched() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "horizontal", "target": "$k" },
            { "id": "c2", "kind": "horizontal", "target": "$r" },
            { "id": "c3", "kind": "parallel", "a": "$r", "b": "$m" },
            { "id": "c4", "kind": "parallel", "a": "$m", "b": "$k" },
            { "id": "c5", "kind": "length", "target": "$k", "value": 10 },
            { "id": "c6", "kind": "length", "target": "$r", "value": 10, "driven": true },
            { "id": "c7", "kind": "vertical", "target": "$n" },
            { "id": "c8", "kind": "vertical", "target": "$n" },
        ]),
        0,
        json!([
            { "id": "c1", "kind": "horizontal", "target": "$k" },
            { "id": "c3", "kind": "parallel", "a": "$k", "b": "$m" },
            { "id": "c5", "kind": "length", "target": "$k", "value": 10 },
            { "id": "c6", "kind": "length", "target": "$k", "value": 10, "driven": true },
            { "id": "c7", "kind": "vertical", "target": "$n" },
            { "id": "c8", "kind": "vertical", "target": "$n" },
        ]),
    );
}

#[test]
fn an_unstated_side_is_the_positive_one() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "line_distance", "a": "$k", "b": "$m", "value": 5 },
            { "id": "c2", "kind": "line_distance", "a": "$r", "b": "$m", "value": 5, "sign": -1 },
        ]),
        2,
        json!([{ "id": "c1", "kind": "line_distance", "a": "$k", "b": "$m", "value": 5 }]),
    );
}

#[test]
fn a_named_copy_is_the_one_that_stays() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "length", "target": "$k", "value": 10 },
            { "id": "c2", "kind": "length", "target": "$r", "value": 10, "name": "w" },
        ]),
        0,
        json!([{ "id": "c2", "kind": "length", "target": "$k", "value": 10, "name": "w" }]),
    );
}

#[test]
fn of_two_named_copies_one_only_measures() {
    let doc = |reads: &str, first: bool, second: bool| {
        let row = |id: &str, at: &str, name: &str, driven: bool| {
            let mut row =
                json!({ "id": id, "kind": "length", "target": at, "value": 10, "name": name });
            if driven {
                row["driven"] = json!(true);
            }
            row
        };
        let second_at = if first || second { "$k" } else { "$r" };
        json!([
            row("c1", "$k", "w", first),
            row("c2", second_at, "h", second),
            { "id": "c3", "kind": "length", "target": "$m", "value": reads },
        ])
    };
    assert_moved(doc("5", false, false), 0, doc("5", false, true));
    // A dimension cannot read a measured one of its own sketch.
    assert_moved(doc("h / 2", false, false), 0, doc("h / 2", true, false));
    let mut both = doc("h + w", false, false);
    let after = cleaned(lines(both.clone()), 0, &[]);
    both[1]["target"] = json!("$k");
    assert_eq!(constraints(&after), both);
}

#[test]
fn a_docked_point_and_a_held_row_survive_the_copy_they_named() {
    assert_moved(
        json!([
            { "id": "c1", "kind": "tangent", "a": "$k", "b": "$m" },
            { "id": "c2", "kind": "tangent", "a": "$r", "b": "$m", "hold": true },
            { "id": "c3", "kind": "dock", "point": "$pxy", "host": "c2" },
        ]),
        0,
        json!([
            { "id": "c1", "kind": "tangent", "a": "$k", "b": "$m", "hold": true },
            { "id": "c3", "kind": "dock", "point": "$pxy", "host": "c1" },
        ]),
    );
}

#[test]
fn a_group_names_the_kept_element_once() {
    let cases = [
        (json!(["$m", "$r", "$k"]), Some(json!(["$m", "$k"]))),
        (json!(["$rend", "$k", "$m"]), Some(json!(["$k", "$m"]))),
        (
            json!(["$rend", "$kstart", "$m"]),
            Some(json!(["$kstart", "$m"])),
        ),
        (json!(["$r", "$k"]), Some(json!(["$k"]))),
        (json!(["$rend", "$kstart"]), None),
    ];
    for (before, after) in cases {
        let group = |refs: Value| json!([{ "id": "g", "kind": "group", "refs": refs }]);
        assert_moved(group(before), 2, after.map_or(json!([]), group));
    }
}

#[test]
fn a_pair_that_cannot_be_merged_is_left_alone_with_every_constraint() {
    let ngon = |refs: Value| json!([{ "id": "c", "kind": "ngon", "refs": refs }]);
    let cases = [
        // The sides of an n-gon are different elements that run one way round.
        (0, ngon(json!(["$m", "$k", "$r"]))),
        (2, ngon(json!(["$m", "$n", "$r"]))),
        // The docked point sits where the two copies touch.
        (
            0,
            json!([
                { "id": "c", "kind": "tangent", "a": "$k", "b": "$r" },
                { "id": "d", "kind": "dock", "point": "$pxy", "host": "c" },
            ]),
        ),
        // One is projected from the other.
        (
            0,
            json!([{ "id": "c", "kind": "projection", "target": "$k", "source": "$r" }]),
        ),
        (
            0,
            json!([{ "id": "c", "kind": "projection", "target": "$k", "source": "@sk1/r" }]),
        ),
    ];
    for (turn, rows) in cases {
        let doc = lines(rows);
        assert_eq!(cleaned(doc.clone(), turn, &["c"]), doc);
    }
    let moved = cleaned(lines(ngon(json!(["$m", "$n", "$r"]))), 0, &[]);
    assert_eq!(constraints(&moved), ngon(json!(["$m", "$n", "$k"])));
}

#[test]
fn a_stale_pair_changes_nothing_and_the_others_still_merge() {
    let doc = lines(json!([{ "id": "c1", "kind": "horizontal", "target": "$r" }]));
    for pair in [
        ("gone", "k", 0),
        ("r", "gone", 0),
        ("k", "k", 0),
        ("r", "p", 0),
        ("r", "k", 4),
    ] {
        let mut stale = doc.clone();
        clean(&mut stale, &[pair], &["c1"]);
        assert_eq!(stale, doc, "{pair:?}");
    }
    let mut mixed = doc;
    clean(&mut mixed, &[("gone", "k", 0), ("r", "k", 0)], &["c1"]);
    // c1 was judged with both pairs merged, so it stays.
    assert_eq!(
        constraints(&mixed),
        json!([{ "id": "c1", "kind": "horizontal", "target": "$k" }])
    );
}

#[test]
fn a_moved_row_that_became_superfluous_goes_in_the_same_step() {
    let rows = json!([
        { "id": "c1", "kind": "horizontal", "target": "$k" },
        { "id": "c2", "kind": "parallel", "a": "$r", "b": "$m" },
    ]);
    let doc = cleaned(lines(rows), 0, &["c2"]);
    assert_eq!(
        constraints(&doc),
        json!([{ "id": "c1", "kind": "horizontal", "target": "$k" }])
    );
}

#[test]
fn the_projection_of_the_removed_element_goes_with_it() {
    assert_moved(
        json!([
            { "id": "p1", "kind": "projection", "target": "$k", "source": "?a" },
            { "id": "p2", "kind": "projection", "target": "$r", "source": "?b" },
            { "id": "c1", "kind": "parallel", "a": "$r", "b": "$m" },
        ]),
        0,
        json!([
            { "id": "p1", "kind": "projection", "target": "$k", "source": "?a" },
            { "id": "c1", "kind": "parallel", "a": "$k", "b": "$m" },
        ]),
    );
}

#[test]
fn a_removed_face_member_is_excluded() {
    let face = |id: &str, token: &str, member: &str| {
        json!({
            "id": id, "kind": "projection", "source": "?face",
            "members": { token: member },
            "cast": { token: { "kind": "line", "params": [0, 0, 10, 0] } },
        })
    };
    let (kept, gone) = (face("f1", "t1", "f1.aa"), face("f2", "t2", "f2.bb"));
    let mut doc = lines(json!([
        kept, gone, { "id": "c1", "kind": "coincident", "a": "$f2.bbstart", "b": "$pxy" },
    ]));
    clean(&mut doc, &[("f2.bb", "f1.aa", 2)], &[]);
    let mut excluded = gone;
    excluded["excluded"] = json!(["t2"]);
    let after = json!([
        kept, excluded, { "id": "c1", "kind": "coincident", "a": "$f1.aaend", "b": "$pxy" },
    ]);
    assert_eq!(constraints(&doc), after);
    // An excluded member is gone: the same plan again finds nothing.
    let once = doc.clone();
    clean(&mut doc, &[("f2.bb", "f1.aa", 2)], &[]);
    assert_eq!(doc, once);
}

fn with_later(turned: bool, later: Value) -> (Value, u8) {
    let mut doc = lines(json!([]));
    let features = doc["features"].as_array_mut().expect("features");
    features.push(later);
    (doc, if turned { 2 } else { 0 })
}

#[test]
fn a_direct_reference_of_another_feature_moves() {
    let (doc, turn) = with_later(
        false,
        json!({
            "id": "sk2", "kind": "sketch",
            "constraints": [
                { "id": "p1", "kind": "projection", "target": "$x", "source": "@sk1/r" },
                { "id": "p2", "kind": "projection", "target": "$y", "source": "@sk1/rr" },
                { "id": "p3", "kind": "projection", "target": "$z", "source": "?6,7;@sk1/r@sk1/m" },
            ],
        }),
    );
    let after = cleaned(doc, turn, &[]);
    let sources = [0, 1, 2].map(|at| after["features"][1]["constraints"][at]["source"].clone());
    // The last one is a pick, named after the element that made it.
    assert_eq!(sources, ["@sk1/k", "@sk1/rr", "?6,7;@sk1/r@sk1/m"]);

    let (doc, turn) = with_later(
        true,
        json!({ "id": "pl", "kind": "plane", "definition": { "p1": "@sk1/r/start" } }),
    );
    let after = cleaned(doc, turn, &[]);
    assert_eq!(after["features"][1]["definition"]["p1"], "@sk1/k/end");

    let (doc, turn) = with_later(
        false,
        json!({ "id": "sw", "kind": "sweep", "sweep": { "path": ["@sk1/k", "@sk1/r", "@sk1/m"] } }),
    );
    let after = cleaned(doc, turn, &[]);
    assert_eq!(
        after["features"][1]["sweep"]["path"],
        json!(["@sk1/k", "@sk1/m"])
    );
}

/// Every reference a feature may store to the removed element, in a hole, whose
/// locations are points, and in an extrude, which takes the whole curve.
#[test]
fn the_selection_ids_a_pick_chip_stores_move_too() {
    let hole = |at: &[&str]| json!({ "id": "ho", "kind": "hole", "hole": { "sketch": at } });
    for (turn, end) in [(0, "start"), (2, "end")] {
        let (doc, _) = with_later(false, hole(&["vertex:sk1:r:start", "vertex:sk1:m:start"]));
        let doc = cleaned(doc, turn, &[]);
        let moved = format!("vertex:sk1:k:{end}");
        assert_eq!(doc["features"][1], hole(&[&moved, "vertex:sk1:m:start"]));
    }
    let extrude = |at: &[&str]| json!({ "id": "ex", "kind": "extrude", "extrude": { "sketch": at, "distance": 5 } });
    let (doc, turn) = with_later(false, extrude(&["entity:sk1:r", "entity:sk1:m"]));
    let after = cleaned(doc, turn, &[]);
    assert_eq!(
        after["features"][1],
        extrude(&["entity:sk1:k", "entity:sk1:m"])
    );
    // Both copies picked, in two spellings.
    let (doc, turn) = with_later(false, extrude(&["@sk1/k", "entity:sk1:r"]));
    assert_eq!(cleaned(doc, turn, &[])["features"][1], extrude(&["@sk1/k"]));
    // Read as a whole curve, which has a direction. A vertex pick on a path
    // names the curve it is on.
    for held in ["entity:sk1:r", "vertex:sk1:r:start"] {
        let (doc, turn) = with_later(true, extrude(&[held]));
        assert_eq!(cleaned(doc.clone(), turn, &[]), doc, "{held}");
    }
}

/// Two sketches may use the same element id: a pick in the other one is a pick
/// of its own.
#[test]
fn a_pick_of_the_same_id_in_another_sketch_stays() {
    let sweep = |at: &[&str]| json!({ "id": "sw", "kind": "sweep", "sweep": { "path": at } });
    let hole = |at: &[&str]| json!({ "id": "ho", "kind": "hole", "hole": { "sketch": at } });
    for (before, after) in [
        (sweep(&["@sk2/k", "@sk1/r"]), sweep(&["@sk2/k", "@sk1/k"])),
        (
            hole(&["vertex:sk2:k:start", "vertex:sk1:r:start"]),
            hole(&["vertex:sk2:k:start", "vertex:sk1:k:start"]),
        ),
    ] {
        let (doc, turn) = with_later(false, before);
        assert_eq!(cleaned(doc, turn, &[])["features"][1], after);
    }
}

#[test]
fn a_bare_reversed_ellipse_still_means_its_centre() {
    let row = |at: &str| json!([{ "id": "c", "kind": "point_distance", "a": at, "b": "$pxy", "value": 5, "driven": true }]);
    let doc = cleaned(doc_of("ellipse", json!([0, 0, 6, 3, 0]), row("$r")), 2, &[]);
    assert_eq!(constraints(&doc), row("$k"));
}

#[test]
fn a_copy_of_a_copy_goes_where_the_last_one_stays() {
    let mut doc = lines(json!([
        { "id": "c1", "kind": "point_distance", "a": "$rstart", "b": "$pxy", "value": 4 },
        { "id": "c2", "kind": "point_distance", "a": "$kstart", "b": "$pxy", "value": 5 },
    ]));
    clean(&mut doc, &[("r", "k", 2), ("k", "m", 2)], &[]);
    let row = |id: &str, at: &str, value: u8| json!({ "id": id, "kind": "point_distance", "a": at, "b": "$pxy", "value": value });
    assert_eq!(
        constraints(&doc),
        json!([row("c1", "$mstart", 4), row("c2", "$mend", 5)])
    );
}

/// A pasted drawing brings a thousand copies: the work per pair must not grow
/// with the sketch. Generous, so that only a squared step can fail it.
#[test]
fn a_thousand_pairs_merge_in_one_pass() {
    let count = 4000;
    let ids: Vec<String> = (0..count).map(|i| format!("e{i}_")).collect();
    let pairs: Vec<(String, String)> = ids
        .iter()
        .map(|id| (format!("copy{id}"), id.clone()))
        .collect();
    let all = || {
        ids.iter()
            .cloned()
            .chain(pairs.iter().map(|(copy, _)| copy.clone()))
    };
    let refs: Vec<String> = all().map(|id| format!("${id}")).collect();
    let mut rows = vec![json!({ "id": "g", "kind": "group", "refs": refs })];
    rows.extend(all().map(
        |id| json!({ "id": format!("h{id}"), "kind": "horizontal", "target": format!("${id}") }),
    ));
    let mut doc = json!({ "version": 12, "kind": "part", "features": [{
        "id": "sk1", "kind": "sketch", "constraints": rows,
        "entities": all().map(|id| json!({ "id": id, "kind": "line" })).collect::<Vec<_>>(),
        "initial": all().map(|id| (id, json!([0, 0, 1, 0]))).collect::<serde_json::Map<_, _>>(),
    }]});
    let plan: Vec<(&str, &str, u8)> = pairs
        .iter()
        .map(|(copy, id)| (copy.as_str(), id.as_str(), 0))
        .collect();
    let started = std::time::Instant::now();
    clean(&mut doc, &plan, &[]);
    let took = started.elapsed();
    let rows = constraints(&doc);
    assert_eq!(rows.as_array().map(Vec::len), Some(count + 1));
    assert_eq!(rows[0]["refs"].as_array().map(Vec::len), Some(count));
    assert!(took.as_secs() < 8, "{took:?}");
}

#[test]
fn a_feature_that_takes_the_direction_of_a_curve_never_sees_it_flip() {
    let (doc, turn) = with_later(
        true,
        json!({ "id": "pat", "kind": "linear_pattern", "linear_pattern": { "direction_query": "@sk1/r" } }),
    );
    assert_eq!(cleaned(doc.clone(), turn, &[]), doc);
}

#[test]
fn a_recorded_plan_without_duplicates_still_reads() {
    let old = json!({
        "type": "remove_dangling_content",
        "features": { "sk1": { "projections": [], "constraints": ["c1"] } },
    });
    let read: PartMutation = serde_json::from_value(old.clone()).expect("an old journal row");
    assert_eq!(serde_json::to_value(read).expect("json"), old);
}

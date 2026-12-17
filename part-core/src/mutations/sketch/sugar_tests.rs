//! The sugar reducers against the TypeScript applier's pinned behaviour: the
//! authored blocks, the constraint order (it fixes the minted id sequence),
//! the refusal sentences, and the offset corner rebuild.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use doc_core::ids::IdSource;

use super::add_constraint::AddEnv;
use super::offset::apply_offset;
use super::sugar::{
    add_center_rect, add_ngon, add_rect, add_three_point_arc, NgonAdd, RectAdd, ThreePointArcAdd,
};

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

fn bare_sketch() -> Value {
    json!({ "features": [{ "id": "sk", "kind": "sketch" }] })
}

/// Run one reducer with a seeded mint and collect the warning sentences.
fn run(
    doc: &mut Value,
    reducer: impl FnOnce(&mut Value, &mut AddEnv) -> Result<(), doc_core::refusal::Refusal>,
) -> Vec<String> {
    let mut source = IdSource::new(11);
    let mut mint = |bytes: usize| source.mint(bytes);
    let mut warnings = Vec::new();
    let brep: Vec<String> = Vec::new();
    let mut env = AddEnv {
        brep_operands: &brep,
        mint: &mut mint,
        warnings: &mut warnings,
    };
    reducer(doc, &mut env).expect("no refusal");
    warnings
        .iter()
        .map(|w| w["message"].as_str().unwrap_or("").to_string())
        .collect()
}

fn feature(doc: &Value) -> &Value {
    &doc["features"][0]
}

fn entity_ids(doc: &Value) -> Vec<String> {
    feature(doc)["entities"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .map(|row| row["id"].as_str().unwrap_or("").to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn kinds(doc: &Value) -> Vec<String> {
    feature(doc)["constraints"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .map(|row| row["kind"].as_str().unwrap_or("").to_string())
                .collect()
        })
        .unwrap_or_default()
}

fn params(doc: &Value, id: &str) -> Vec<f64> {
    feature(doc)["initial"][id]
        .as_array()
        .expect("params")
        .iter()
        .map(|v| v.as_f64().expect("number"))
        .collect()
}

fn ids(list: &[&str]) -> Vec<String> {
    list.iter().map(|id| (*id).to_string()).collect()
}

fn rect<'a>(a: [f64; 2], b: [f64; 2]) -> RectAdd<'a> {
    RectAdd {
        a,
        b,
        a_ref: None,
        b_ref: None,
        entity_ids: None,
        dimensions: false,
        construction: false,
    }
}

// ─── rectangles ───

#[test]
fn a_rect_authors_four_lines_and_eight_constraints_in_order() {
    let mut doc = bare_sketch();
    let block = ids(&["la", "lb", "lc", "ld"]);
    let mut add = rect([0.0, 0.0], [10.0, 5.0]);
    add.entity_ids = Some(&block);
    let warnings = run(&mut doc, |doc, env| add_rect(doc, "sk", &add, env));
    assert!(warnings.is_empty(), "{warnings:?}");
    assert_eq!(entity_ids(&doc), block);
    assert_eq!(params(&doc, "la"), vec![0.0, 0.0, 10.0, 0.0]);
    assert_eq!(params(&doc, "lb"), vec![10.0, 0.0, 10.0, 5.0]);
    assert_eq!(params(&doc, "lc"), vec![10.0, 5.0, 0.0, 5.0]);
    assert_eq!(params(&doc, "ld"), vec![0.0, 5.0, 0.0, 0.0]);
    assert_eq!(
        kinds(&doc),
        [
            "coincident",
            "coincident",
            "coincident",
            "coincident",
            "equal_length",
            "equal_length",
            "horizontal",
            "vertical"
        ]
    );
    assert_eq!(feature(&doc)["constraints"][0]["a"], "$laend");
    assert_eq!(feature(&doc)["constraints"][0]["b"], "$lbstart");
}

#[test]
fn a_rect_with_dimensions_adds_width_then_height_unless_both_corners_snap() {
    let mut doc = bare_sketch();
    let mut add = rect([1.0, 1.0], [4.5, -2.0]);
    add.dimensions = true;
    add.a_ref = Some("@builtin_origin");
    run(&mut doc, |doc, env| add_rect(doc, "sk", &add, env));
    let rows = feature(&doc)["constraints"].as_array().unwrap().clone();
    assert_eq!(rows[8]["kind"], "length");
    assert_eq!(rows[8]["value"].as_f64(), Some(3.5));
    assert_eq!(rows[9]["value"].as_f64(), Some(3.0));
    // The p0 pin comes last, on lA's start.
    assert_eq!(rows[10]["kind"], "coincident");
    assert_eq!(rows[10]["b"], "@builtin_origin");

    // An empty string is no ref (JavaScript truthiness), so it still dimensions.
    let mut doc = bare_sketch();
    let mut add = rect([0.0, 0.0], [2.0, 2.0]);
    add.dimensions = true;
    add.a_ref = Some("@builtin_origin");
    add.b_ref = Some("");
    run(&mut doc, |doc, env| add_rect(doc, "sk", &add, env));
    assert_eq!(kinds(&doc).iter().filter(|k| *k == "length").count(), 2);
}

#[test]
fn a_degenerate_rect_writes_nothing_not_even_containers() {
    for (p0, p1) in [
        ([3.0, 4.0], [3.0, 9.0]),
        ([3.0, 4.0], [9.0, 4.0]),
        ([3.0, 4.0], [f64::NAN, 9.0]),
    ] {
        let mut doc = bare_sketch();
        let before = doc.clone();
        let add = rect(p0, p1);
        let warnings = run(&mut doc, |doc, env| add_rect(doc, "sk", &add, env));
        assert_eq!(doc, before);
        assert_eq!(warnings, ["applyAddRect: degenerate rectangle skipped"]);
    }
}

#[test]
fn a_center_rect_names_the_click_diagonal_for_its_midpoint() {
    let mut doc = bare_sketch();
    let block = ids(&["la", "lb", "lc", "ld", "pc"]);
    let mut add = rect([1.0, 1.0], [4.0, 3.0]);
    add.entity_ids = Some(&block);
    add.b_ref = Some("vertex:sk:other:end");
    run(&mut doc, |doc, env| add_center_rect(doc, "sk", &add, env));
    assert_eq!(params(&doc, "la"), vec![-2.0, -1.0, 4.0, -1.0]);
    assert_eq!(params(&doc, "pc"), vec![1.0, 1.0]);
    let rows = feature(&doc)["constraints"].as_array().unwrap();
    let midpoint = &rows[8];
    assert_eq!(midpoint["kind"], "midpoint");
    assert_eq!(midpoint["point_a"], "$lastart");
    assert_eq!(midpoint["point_b"], "$lcstart");
    assert_eq!(midpoint["point"], "$pcxy");
    // The corner pin lands on lC's start, the clicked corner.
    assert_eq!(rows[9]["a"], "$lcstart");
}

#[test]
fn an_authored_block_is_refused_by_name_before_any_write() {
    let base = sketch(
        json!([{ "id": "line1", "kind": "line" }]),
        json!({ "line1": [0, 0, 1, 0] }),
        json!([{ "id": "c1", "kind": "horizontal", "target": "$line1" }]),
    );
    let cases: [(Vec<String>, &str); 6] = [
        (
            ids(&["a", "b", "c"]),
            "applyAddRect: entityIds must hold 4 ids",
        ),
        (
            ids(&["a", "b", "", "d"]),
            "applyAddRect: entityIds must be non-empty strings",
        ),
        (
            ids(&["a", "b/x", "c", "d"]),
            "applyAddRect: entityIds must be ref-safe (no \"/\", \":\" or whitespace)",
        ),
        (
            ids(&["a", "b", "c", "d\u{FEFF}"]),
            "applyAddRect: entityIds must be ref-safe (no \"/\", \":\" or whitespace)",
        ),
        (
            ids(&["a", "b", "a", "d"]),
            "applyAddRect: entityIds must not repeat an id",
        ),
        (
            ids(&["a", "b", "c1", "d"]),
            "applyAddRect: entity id already exists in the sketch",
        ),
    ];
    for (block, message) in cases {
        let mut doc = base.clone();
        let mut add = rect([0.0, 0.0], [2.0, 2.0]);
        add.entity_ids = Some(&block);
        let warnings = run(&mut doc, |doc, env| add_rect(doc, "sk", &add, env));
        assert_eq!(doc, base, "{message}");
        assert_eq!(warnings, [message]);
    }
    // U+0085 is not a JavaScript `\s`, so it is an accepted id character.
    let mut doc = base.clone();
    let block = ids(&["a", "b", "c", "d\u{85}"]);
    let mut add = rect([0.0, 0.0], [2.0, 2.0]);
    add.entity_ids = Some(&block);
    let warnings = run(&mut doc, |doc, env| add_rect(doc, "sk", &add, env));
    assert!(warnings.is_empty());
    assert_eq!(entity_ids(&doc).len(), 5);
}

// ─── n-gon ───

fn ngon<'a>(sides: f64) -> NgonAdd<'a> {
    NgonAdd {
        center: [0.0, 0.0],
        corner: [10.0, 0.0],
        sides,
        center_ref: None,
        corner_ref: None,
        entity_ids: None,
        dimensions: false,
        construction: false,
    }
}

#[test]
fn an_ngon_floors_its_side_count_and_writes_one_regularity_row() {
    let mut doc = bare_sketch();
    let block = ids(&["l0", "l1", "l2", "l3", "cc"]);
    let mut add = ngon(4.7);
    add.entity_ids = Some(&block);
    add.dimensions = true;
    run(&mut doc, |doc, env| add_ngon(doc, "sk", &add, env));
    assert_eq!(entity_ids(&doc), block);
    assert_eq!(params(&doc, "l0"), vec![10.0, 0.0, 0.0, 10.0]);
    assert_eq!(params(&doc, "cc"), vec![0.0, 0.0, 10.0]);
    assert_eq!(feature(&doc)["entities"][4]["construction"], true);
    let rows = feature(&doc)["constraints"].as_array().unwrap();
    let ngon_row = &rows[4];
    assert_eq!(ngon_row["kind"], "ngon");
    assert_eq!(ngon_row["refs"], json!(["$l0", "$l1", "$l2", "$l3"]));
    assert_eq!(ngon_row["circle"], "$cc");
    assert_eq!(&kinds(&doc)[5..], ["radius", "horizontal"]);
}

#[test]
fn an_ngon_with_a_pinned_corner_skips_the_dimensions_and_refuses_non_finite() {
    let mut doc = bare_sketch();
    let mut add = ngon(6.0);
    add.dimensions = true;
    add.corner_ref = Some("vertex:sk:x:end");
    add.center_ref = Some("@builtin_origin");
    run(&mut doc, |doc, env| add_ngon(doc, "sk", &add, env));
    // Six coincidents, the ngon row, the centre pin then the corner pin.
    assert_eq!(kinds(&doc).len(), 9);
    assert_eq!(kinds(&doc)[6], "ngon");

    let mut doc = bare_sketch();
    let before = doc.clone();
    let add = ngon(f64::NAN);
    let warnings = run(&mut doc, |doc, env| add_ngon(doc, "sk", &add, env));
    assert_eq!(doc, before);
    assert_eq!(warnings, ["applyAddNgon: ignoring non-finite geometry"]);
}

// A huge side count once wrapped `n + 1` to 0, so an empty authored block
// passed the length check and the slice panicked.
#[test]
fn a_huge_side_count_is_refused_without_overflow() {
    let mut doc = bare_sketch();
    let before = doc.clone();
    let empty: Vec<String> = Vec::new();
    let mut add = ngon(1e10);
    add.entity_ids = Some(&empty);
    let warnings = run(&mut doc, |doc, env| add_ngon(doc, "sk", &add, env));
    assert_eq!(doc, before);
    assert_eq!(
        warnings,
        ["applyAddNgon: entityIds must hold 10000000001 ids"]
    );

    let add = ngon(f64::MAX);
    let warnings = run(&mut doc, |doc, env| add_ngon(doc, "sk", &add, env));
    assert_eq!(doc, before);
    assert_eq!(warnings.len(), 1);
    assert!(
        warnings[0].contains("exceed the sketch entity limit"),
        "{warnings:?}"
    );
}

// ─── three-point arc ───

fn arc<'a>(start: [f64; 2], through: [f64; 2], end: [f64; 2]) -> ThreePointArcAdd<'a> {
    ThreePointArcAdd {
        start,
        through,
        end,
        start_ref: None,
        end_ref: None,
        entity_id: Some("a1"),
        construction: false,
    }
}

#[test]
fn a_clockwise_three_point_arc_pins_each_ref_to_its_own_point() {
    let mut doc = bare_sketch();
    let mut add = arc([10.0, 0.0], [0.0, -10.0], [-10.0, 0.0]);
    add.start_ref = Some("vertex:sk:p:xy");
    run(&mut doc, |doc, env| {
        add_three_point_arc(doc, "sk", &add, env)
    });
    // Clockwise through the bottom: the stored arc runs from the given end.
    assert_eq!(params(&doc, "a1"), vec![0.0, 0.0, 10.0, 180.0, 0.0]);
    assert_eq!(feature(&doc)["constraints"][0]["a"], "$a1end");
    // A plain arc materializes no constraint list until it pins something.
    let mut doc = bare_sketch();
    let add = arc([10.0, 0.0], [0.0, 10.0], [-10.0, 0.0]);
    run(&mut doc, |doc, env| {
        add_three_point_arc(doc, "sk", &add, env)
    });
    assert!(feature(&doc).get("constraints").is_none());
}

#[test]
fn a_three_point_arc_names_the_pair_that_coincides() {
    let cases = [
        (
            arc([0.0, 0.0], [1.0, 1.0], [0.0, 0.0]),
            "applyAddThreePointArc: start and end coincide; use a circle",
        ),
        (
            arc([0.0, 0.0], [0.0, 0.0], [2.0, 0.0]),
            "applyAddThreePointArc: start and through coincide; an arc needs three distinct points",
        ),
        (
            arc([0.0, 0.0], [1.0, 0.0], [2.0, 0.0]),
            "applyAddThreePointArc: start, through and end are collinear; an arc needs a bend, use a line",
        ),
    ];
    for (add, message) in cases {
        let mut doc = bare_sketch();
        let warnings = run(&mut doc, |doc, env| {
            add_three_point_arc(doc, "sk", &add, env)
        });
        assert_eq!(warnings, [message]);
        assert_eq!(doc, bare_sketch());
    }
}

// ─── offset ───

fn square() -> Value {
    sketch(
        json!([
            { "id": "a", "kind": "line" },
            { "id": "b", "kind": "line" },
            { "id": "c", "kind": "line" },
            { "id": "d", "kind": "line" },
        ]),
        json!({
            "a": [0, 0, 10, 0],
            "b": [10, 0, 10, 10],
            "c": [10, 10, 0, 10],
            "d": [0, 10, 0, 0],
        }),
        json!([
            { "id": "k1", "kind": "coincident", "a": "$aend", "b": "$bstart" },
            { "id": "k2", "kind": "coincident", "a": "$bend", "b": "$cstart" },
        ]),
    )
}

#[test]
fn an_offset_square_is_mitred_corner_to_corner_on_both_join_styles() {
    let mut doc = square();
    let sources = ids(&["a", "b", "c", "d"]);
    // The adapter's side plan says outward is -1 for a CCW square's left normal.
    let factors: BTreeMap<String, f64> = sources.iter().map(|id| (id.clone(), -1.0)).collect();
    let warnings = run(&mut doc, |doc, env| {
        apply_offset(doc, "sk", &sources, 2.0, Some(&factors), env)
    });
    assert!(warnings.is_empty(), "{warnings:?}");
    let all = entity_ids(&doc);
    let clones = &all[4..];
    assert_eq!(clones.len(), 4);
    // Two explicit coincidents plus two coordinate-welded joints, mitred.
    assert_eq!(params(&doc, &clones[0]), vec![-2.0, -2.0, 12.0, -2.0]);
    assert_eq!(params(&doc, &clones[1]), vec![12.0, -2.0, 12.0, 12.0]);
    assert_eq!(params(&doc, &clones[3]), vec![-2.0, 12.0, -2.0, -2.0]);
    let k = kinds(&doc);
    assert_eq!(k.iter().filter(|k| *k == "parallel").count(), 4);
    // Two source coincidents plus four rebuilt corners.
    assert_eq!(k.iter().filter(|k| *k == "coincident").count(), 6);
}

#[test]
fn an_offset_without_factors_keeps_the_seed_rule_and_skips_a_zero_line() {
    let mut doc = sketch(
        json!([
            { "id": "z", "kind": "line" },
            { "id": "c", "kind": "circle" },
            { "id": "s", "kind": "fit_spline", "handles": [1, 0] },
        ]),
        json!({ "z": [1, 1, 1, 1], "c": [0, 0, 1], "s": [0, 0, 1, 1, 2, 0] }),
        json!([]),
    );
    let sources = ids(&["z", "c", "s"]);
    run(&mut doc, |doc, env| {
        apply_offset(doc, "sk", &sources, -5.0, None, env)
    });
    let all = entity_ids(&doc);
    assert_eq!(all.len(), 5);
    // The circle radius floors at 1e-6; the spline is a copy with its handles.
    assert_eq!(params(&doc, &all[3]), vec![0.0, 0.0, 1e-6]);
    assert_eq!(feature(&doc)["entities"][4]["handles"], json!([1, 0]));
    assert_eq!(kinds(&doc), ["concentric"]);
}

#[test]
fn a_tangent_line_arc_joint_keeps_a_coincident_and_a_tangent() {
    // A line running into a quarter arc it meets tangentially.
    let mut doc = sketch(
        json!([{ "id": "l", "kind": "line" }, { "id": "r", "kind": "arc" }]),
        json!({ "l": [0, 0, 10, 0], "r": [10, 5, 5, -90, 0] }),
        json!([{ "id": "k", "kind": "coincident", "a": "$lend", "b": "$rstart" }]),
    );
    let sources = ids(&["l", "r"]);
    run(&mut doc, |doc, env| {
        apply_offset(doc, "sk", &sources, 1.0, None, env)
    });
    let all = entity_ids(&doc);
    assert_eq!(
        kinds(&doc),
        [
            "coincident",
            "parallel",
            "concentric",
            "coincident",
            "tangent"
        ]
    );
    // The free line end snaps onto the anchored arc end.
    let arc = params(&doc, &all[3]);
    let line = params(&doc, &all[2]);
    let theta = arc[3].to_radians();
    assert!((line[2] - (arc[0] + arc[2] * theta.cos())).abs() < 1e-6);
    assert!((line[3] - (arc[1] + arc[2] * theta.sin())).abs() < 1e-6);
}

#[test]
fn a_non_finite_offset_warns_after_materializing_like_the_applier() {
    let mut doc = bare_sketch();
    let sources = ids(&["a"]);
    let warnings = run(&mut doc, |doc, env| {
        apply_offset(doc, "sk", &sources, f64::INFINITY, None, env)
    });
    assert_eq!(warnings, ["applyAddOffset: ignoring non-finite distance"]);
    assert_eq!(feature(&doc)["entities"], json!([]));
}

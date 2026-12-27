//! The cleanup (`remove_dangling_content`) case by case: what holds geometry
//! stays (a broken projection with a position, a dormant face with a usable
//! cast row), what never had any goes with every constraint naming it.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::sketch::dangling::remove_dangling_content;
use super::DanglingContent;

fn plan(
    feature: &str,
    projections: &[&str],
    constraints: &[&str],
) -> BTreeMap<String, DanglingContent> {
    let mut plans = BTreeMap::new();
    plans.insert(
        feature.to_string(),
        DanglingContent {
            projections: projections.iter().map(|id| (*id).to_string()).collect(),
            constraints: constraints.iter().map(|id| (*id).to_string()).collect(),
            ..Default::default()
        },
    );
    plans
}

fn sketch_doc(constraints: Value) -> Value {
    json!({
        "version": 10,
        "kind": "part",
        "features": [{
            "id": "sk1",
            "kind": "sketch",
            "entities": [{ "id": "l1", "kind": "line" }],
            "initial": { "l1": [0, 0, 10, 0] },
            "constraints": constraints,
        }],
    })
}

fn constraint_ids(doc: &Value) -> Vec<String> {
    doc["features"][0]["constraints"]
        .as_array()
        .expect("a constraint list")
        .iter()
        .filter_map(|row| row.get("id").and_then(Value::as_str))
        .map(str::to_string)
        .collect()
}

fn constrained(id: &str, kind: &str) -> Value {
    json!({ "id": id, "kind": kind, "a": "$l1", "b": "$l1" })
}

#[test]
fn a_dormant_face_with_nothing_cast_is_removed() {
    let mut doc = sketch_doc(json!([{
        "id": "proj_face",
        "kind": "projection",
        "source": "?face",
        "members": { "u|e_aaaa": "proj_face.aaaaaaaa" },
        "dormant": true
    }]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert!(constraint_ids(&doc).is_empty());
}

#[test]
fn a_dormant_face_with_a_usable_cast_row_stays() {
    let mut doc = sketch_doc(json!([{
        "id": "proj_face",
        "kind": "projection",
        "source": "?face",
        "members": { "u|e_aaaa": "proj_face.aaaaaaaa" },
        "cast": { "u|e_aaaa": { "kind": "line", "params": [0, 0, 4, 0] } },
        "dormant": true
    }]));
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert_eq!(doc, before);
}

#[test]
fn a_cast_row_for_an_excluded_member_is_not_usable() {
    // The lowering draws no row for an excluded member, so its cast row alone
    // cannot keep a dormant face alive.
    let mut doc = sketch_doc(json!([{
        "id": "proj_face",
        "kind": "projection",
        "source": "?face",
        "members": {
            "u|e_aaaa": "proj_face.aaaaaaaa",
            "u|e_bbbb": "proj_face.bbbbbbbb",
        },
        "excluded": ["u|e_bbbb"],
        "cast": { "u|e_bbbb": { "kind": "line", "params": [0, 0, 4, 0] } },
        "dormant": true
    }]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert!(constraint_ids(&doc).is_empty());
}

#[test]
fn a_live_targetless_projection_stays_even_with_an_empty_map() {
    // The schema reserves the targetless form for a face: a live one is the
    // user's wire, and only the explicit delete freezes it.
    let mut doc = sketch_doc(json!([
        { "id": "proj_face", "kind": "projection", "source": "?face", "members": {} },
    ]));
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert_eq!(doc, before);
}

/// Every row a single projected line can carry, on `l1`.
fn rows_on_l1() -> Vec<Value> {
    vec![
        json!({ "id": "c_join", "kind": "coincident", "a": "$l1end", "b": "$p1xy" }),
        json!({ "id": "c_driven", "kind": "length", "target": "$l1", "value": 10, "driven": true }),
        json!({ "id": "c_hold", "kind": "parallel", "a": "$l1", "b": "$l2", "hold": true }),
        json!({ "id": "c_spare", "kind": "horizontal", "target": "$l2" }),
    ]
}

fn projection(id: &str, target: &str) -> Value {
    json!({ "id": id, "kind": "projection", "target": target, "source": "?edge", "dormant": true })
}

#[test]
fn a_broken_projection_with_geometry_stays_with_its_constraints() {
    let mut rows = vec![projection("proj_l1", "$l1")];
    rows.extend(rows_on_l1());
    let mut doc = sketch_doc(json!(rows));
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_l1"], &[]));
    assert_eq!(doc, before);
}

#[test]
fn a_second_projection_on_an_element_goes_alone() {
    let mut rows = vec![projection("proj_l1", "$l1")];
    rows.extend(rows_on_l1());
    let expected = sketch_doc(json!(rows));
    rows.push(projection("proj_again", "$l1"));
    // The first may be broken as well; it still has geometry and stays.
    for flagged in [&["proj_again"][..], &["proj_l1", "proj_again"][..]] {
        let mut doc = sketch_doc(json!(rows));
        remove_dangling_content(&mut doc, &plan("sk1", flagged, &[]));
        assert_eq!(doc, expected);
    }
}

#[test]
fn a_projection_without_geometry_goes_with_its_element_and_constraints() {
    // No stored block, and the default block the old fallback baked, are the
    // two spellings of "never had a position".
    for stored in [None, Some(json!([0, 0, 0, 0]))] {
        let mut rows = vec![projection("proj_l1", "$l1")];
        rows.extend(rows_on_l1());
        rows.push(json!({ "id": "g", "kind": "group", "refs": ["$l2", "$l1", "$l3"] }));
        let mut doc = sketch_doc(json!(rows));
        let sketch = &mut doc["features"][0];
        sketch["entities"] = json!([
            { "id": "l1", "kind": "line" },
            { "id": "l2", "kind": "line" },
            { "id": "l3", "kind": "line" },
            { "id": "p1", "kind": "point" },
        ]);
        sketch["initial"] = json!({ "l2": [0, 1, 5, 1], "l3": [0, 2, 5, 3], "p1": [0, 0] });
        let mut expected = doc.clone();
        if let Some(block) = stored {
            doc["features"][0]["initial"]["l1"] = block;
        }
        remove_dangling_content(&mut doc, &plan("sk1", &["proj_l1"], &[]));
        expected["features"][0]["entities"]
            .as_array_mut()
            .expect("entities")
            .remove(0);
        // The group keeps holding the members that are left.
        expected["features"][0]["constraints"] = json!([
            { "id": "c_spare", "kind": "horizontal", "target": "$l2" },
            { "id": "g", "kind": "group", "refs": ["$l2", "$l3"] },
        ]);
        assert_eq!(doc, expected);
    }
}

#[test]
fn a_projection_named_empty_goes_whatever_the_document_stores() {
    // A replay settles after every step, so it can hold a position or a cast
    // the recording never had when its write-back removed the row.
    let mut rows = vec![projection("proj_l1", "$l1")];
    rows.extend(rows_on_l1());
    rows.push(json!({
        "id": "proj_face",
        "kind": "projection",
        "source": "?face",
        "members": { "u|e_aaaa": "proj_face.aaaaaaaa" },
        "cast": { "u|e_aaaa": { "kind": "line", "params": [0, 0, 1, 1] } },
    }));
    rows.push(json!({ "id": "c_member", "kind": "horizontal", "target": "$proj_face.aaaaaaaa" }));
    let mut doc = sketch_doc(json!(rows));
    let plans = BTreeMap::from([(
        "sk1".to_string(),
        DanglingContent {
            empty: vec!["proj_l1".to_string(), "proj_face".to_string()],
            ..Default::default()
        },
    )]);
    remove_dangling_content(&mut doc, &plans);
    assert_eq!(constraint_ids(&doc), ["c_spare"]);
    assert_eq!(doc["features"][0]["entities"], json!([]));
    assert_eq!(doc["features"][0]["initial"], json!({}));
}

#[test]
fn an_empty_face_takes_every_constraint_on_its_members_with_or_without_a_map() {
    // The recording never solved the face, so it holds no member map; a replay
    // that solved it once does. Both must lose the same rows.
    let rows = |face: Value| {
        json!([
            face,
            { "id": "c_parallel", "kind": "parallel", "a": "$l1", "b": "$proj_face.aaaaaaaa" },
            { "id": "c_point", "kind": "coincident", "a": "$l1end", "b": "$proj_face.bbbbbbbbstart" },
            { "id": "c_group", "kind": "group", "refs": ["$l1", "$proj_face.aaaaaaaa"] },
            { "id": "c_other", "kind": "horizontal", "target": "$proj_face2.aaaaaaaa" },
            { "id": "c_spare", "kind": "horizontal", "target": "$l1" },
        ])
    };
    let face = json!({ "id": "proj_face", "kind": "projection", "source": "?face" });
    let mut solved = face.clone();
    solved["members"] = json!({ "u|e_aaaa": "proj_face.aaaaaaaa" });
    for face in [face, solved] {
        let mut doc = sketch_doc(rows(face));
        let plans = BTreeMap::from([(
            "sk1".to_string(),
            DanglingContent {
                empty: vec!["proj_face".to_string()],
                ..Default::default()
            },
        )]);
        remove_dangling_content(&mut doc, &plans);
        assert_eq!(constraint_ids(&doc), ["c_group", "c_other", "c_spare"]);
        assert_eq!(doc["features"][0]["constraints"][0]["refs"], json!(["$l1"]));
    }
}

#[test]
fn an_empty_projection_leaves_an_element_another_projection_holds() {
    let mut rows = vec![
        projection("proj_gone", "$l1"),
        projection("proj_live", "$l1"),
    ];
    rows.extend(rows_on_l1());
    let before = sketch_doc(json!(rows));
    let empty = |ids: &[&str]| {
        BTreeMap::from([(
            "sk1".to_string(),
            DanglingContent {
                empty: ids.iter().map(|id| id.to_string()).collect(),
                ..Default::default()
            },
        )])
    };

    // The row alone goes: the other projection drives the element from now on.
    let mut doc = before.clone();
    remove_dangling_content(&mut doc, &empty(&["proj_gone"]));
    let mut kept = constraint_ids(&before);
    kept.retain(|id| id != "proj_gone");
    assert_eq!(constraint_ids(&doc), kept);
    assert_eq!(
        doc["features"][0]["entities"],
        before["features"][0]["entities"]
    );
    assert_eq!(
        doc["features"][0]["initial"],
        before["features"][0]["initial"]
    );

    // Both named: nothing holds the element any more.
    let mut doc = before;
    remove_dangling_content(&mut doc, &empty(&["proj_gone", "proj_live"]));
    assert_eq!(constraint_ids(&doc), ["c_spare"]);
    assert_eq!(doc["features"][0]["entities"], json!([]));
}

#[test]
fn an_unflagged_projection_without_geometry_stays() {
    // One just added has no position before its first solve.
    let mut doc = sketch_doc(json!([projection("proj_new", "$l9")]));
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &[], &[]));
    assert_eq!(doc, before);
}

#[test]
fn a_dead_face_takes_the_constraints_on_its_member_ids() {
    let mut doc = sketch_doc(json!([
        {
            "id": "proj_face",
            "kind": "projection",
            "source": "?face",
            "members": {
                "u|e_aaaa": "proj_face.aaaaaaaa",
                "u|e_bbbb": "proj_face.bbbbbbbb"
            },
            "dormant": true
        },
        { "id": "c_member", "kind": "coincident", "a": "$l1start", "b": "$proj_face.aaaaaaaa" },
        { "id": "c_member_point", "kind": "coincident", "a": "$l1end", "b": "$proj_face.bbbbbbbbstart" },
        {
            "id": "c_member_driven",
            "kind": "line_distance",
            "a": "$proj_face.aaaaaaaa",
            "b": "$l1",
            "value": 3,
            "driven": true
        },
        {
            "id": "c_member_held",
            "kind": "horizontal",
            "a": "$proj_face.bbbbbbbb",
            "b": "$l1",
            "hold": true
        },
        { "id": "c_keep", "kind": "vertical", "target": "$l1" },
    ]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert_eq!(constraint_ids(&doc), ["c_keep"]);
}

#[test]
fn a_superfluous_row_still_goes_and_a_held_or_driven_one_stays() {
    let mut doc = sketch_doc(json!([
        constrained("c_super", "horizontal"),
        {
            "id": "c_held",
            "kind": "parallel",
            "a": "$l1",
            "b": "$l1",
            "hold": true
        },
        json!({ "id": "c_driven", "kind": "length", "target": "$l1", "value": 4, "driven": true }),
        constrained("c_keep", "vertical"),
    ]));
    remove_dangling_content(
        &mut doc,
        &plan("sk1", &[], &["c_super", "c_held", "c_driven"]),
    );
    assert_eq!(constraint_ids(&doc), ["c_held", "c_driven", "c_keep"]);
}

#[test]
fn a_nary_refs_array_is_swept_too() {
    let mut doc = sketch_doc(json!([
        {
            "id": "proj_face",
            "kind": "projection",
            "source": "?face",
            "members": { "u|e_aaaa": "proj_face.aaaaaaaa" },
            "dormant": true
        },
        {
            "id": "c_ngon",
            "kind": "equal_length",
            "refs": ["$proj_face.aaaaaaaa", "$l1"]
        },
        { "id": "c_keep", "kind": "vertical", "target": "$l1" },
    ]));
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_face"], &[]));
    assert_eq!(constraint_ids(&doc), ["c_keep"]);
}

#[test]
fn a_projected_point_at_the_origin_has_geometry() {
    // A point's default block is a real place, so a stored one is a position.
    let mut doc = sketch_doc(json!([projection("proj_p", "$p1")]));
    doc["features"][0]["entities"] = json!([{ "id": "p1", "kind": "point" }]);
    doc["features"][0]["initial"] = json!({ "p1": [0, 0] });
    let before = doc.clone();
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_p"], &[]));
    assert_eq!(doc, before);
}

#[test]
fn a_named_dimension_stays() {
    let mut doc = sketch_doc(json!([
        { "id": "c_blank", "kind": "length", "target": "$l1", "value": 10, "name": " " },
        { "id": "c_named", "kind": "length", "target": "$l1", "value": 10, "name": "w" },
    ]));
    remove_dangling_content(&mut doc, &plan("sk1", &[], &["c_blank", "c_named"]));
    assert_eq!(constraint_ids(&doc), ["c_named"]);
}

/// The ids left of `rows` when the solve calls `unused` redundant, on a line, an
/// arc, a spline and a point. `l1` is construction geometry and bounds no area.
fn left_after(rows: &Value, unused: &[&str]) -> Vec<String> {
    let mut doc = sketch_doc(rows.clone());
    doc["features"][0]["entities"] = json!([
        { "id": "l1", "kind": "line", "construction": true },
        { "id": "l2", "kind": "line" },
        { "id": "a1", "kind": "arc" },
        { "id": "s1", "kind": "spline" },
        { "id": "p1", "kind": "point" },
        { "id": "x1", "kind": "line" },
    ]);
    remove_dangling_content(&mut doc, &plan("sk1", &["proj_x1"], unused));
    constraint_ids(&doc)
}

#[test]
fn a_dock_host_stays_while_its_dock_does() {
    let host = json!({ "id": "t", "kind": "tangent", "a": "$l1", "b": "$a1" });
    let dock = json!({ "id": "k", "kind": "dock", "point": "$p1xy", "host": "t" });
    assert_eq!(left_after(&json!([host, dock]), &["t"]), ["t", "k"]);
    assert!(left_after(&json!([host, dock]), &["t", "k"]).is_empty());
}

#[test]
fn the_contact_of_a_tangent_stays_and_its_copy_goes() {
    for curve in ["s1", "a1"] {
        let join =
            |id: &str, a: &str, b: &str| json!({ "id": id, "kind": "coincident", "a": a, "b": b });
        let start = format!("${curve}start");
        let rows = json!([
            join("c_point", "$p1xy", "$l1end"),
            join("c_contact", "$l1end", &start),
            join("c_copy", &start, "$l1end"),
            { "id": "t", "kind": "tangent", "a": format!("${curve}"), "b": "$l1" },
        ]);
        assert_eq!(
            left_after(&rows, &["c_point", "c_contact", "c_copy"]),
            ["c_contact", "t"],
        );
        assert!(left_after(&rows, &["c_point", "c_contact", "c_copy", "t"]).is_empty());
    }
}

#[test]
fn what_a_distance_to_an_arc_extreme_reads_stays() {
    let rows = |value: Value| {
        json!([
            { "id": "c_radius", "kind": "diameter", "target": "$a1", "value": 10 },
            { "id": "c_join", "kind": "coincident", "a": "$p1xy", "b": "$a1start" },
            { "id": "d", "kind": "point_distance_x", "a": "$a1center", "b": "$p1xy", "value": value },
        ])
    };
    let unused = ["c_radius", "c_join"];
    // An expression may well be the same length, so it is read as one.
    for value in [json!(-5), json!("w")] {
        assert_eq!(
            left_after(&rows(value), &unused),
            ["c_radius", "c_join", "d"]
        );
    }
    assert_eq!(left_after(&rows(json!(3)), &unused), ["c_join", "d"]);
}

#[test]
fn a_tangent_between_profile_curves_stays_and_its_copy_goes() {
    let tangent =
        |id: &str, a: &str, b: &str| json!({ "id": id, "kind": "tangent", "a": a, "b": b });
    let rows = json!([
        tangent("t", "$l2", "$a1"),
        tangent("t_copy", "$a1", "$l2"),
        tangent("t_construction", "$l1", "$a1"),
    ]);
    assert_eq!(left_after(&rows, &["t", "t_copy", "t_construction"]), ["t"]);
}

#[test]
fn a_coincident_that_closes_a_profile_corner_stays_while_nothing_else_does() {
    let join =
        |id: &str, a: &str, b: &str| json!({ "id": id, "kind": "coincident", "a": a, "b": b });
    let (direct, copy) = (
        join("c", "$l2end", "$s1start"),
        join("copy", "$s1start", "$l2end"),
    );
    let (one, two) = (
        join("p_l", "$p1xy", "$l2end"),
        join("p_s", "$p1xy", "$s1start"),
    );
    let all = ["c", "copy", "p_l", "p_s", "o_l", "o_s", "on", "on_copy"];
    assert_eq!(left_after(&json!([direct, copy]), &all), ["c"]);
    // Through a point, or through the origin.
    assert_eq!(left_after(&json!([one, two]), &all), ["p_l", "p_s"]);
    let origin = json!([
        join("o_l", "$l2end", "@builtin_origin"),
        join("o_s", "@builtin_origin", "$s1start"),
    ]);
    assert_eq!(left_after(&origin, &all), ["o_l", "o_s"]);
    // The builder only knows the direct one, so the way round the point goes.
    assert_eq!(left_after(&json!([one, two, direct]), &all), ["c"]);
    // An end on a curve, and the same on construction geometry.
    let on = json!([
        join("on", "$s1end", "$l2"),
        join("on_copy", "$l2", "$s1end")
    ]);
    assert_eq!(left_after(&on, &all), ["on"]);
    assert!(left_after(&json!([join("on", "$s1end", "$l1")]), &all).is_empty());
}

#[test]
fn a_sketch_with_many_constraints_is_cleaned_up_quickly() {
    // A chain of arcs and lines, each with a contact, a tangent, a radius and a
    // distance to the arc's extreme, and most of them redundant. This takes well under a
    // second; a check of every row against every other grows with the cube of the
    // count. The limit is wide only so that a busy machine cannot fail it.
    let links = 200;
    let mut entities = Vec::new();
    let mut rows = Vec::new();
    let mut unused = Vec::new();
    for i in 0..links {
        let (line, arc) = (format!("$line{i}"), format!("$arc{i}"));
        entities.push(json!({ "id": format!("line{i}"), "kind": "line" }));
        entities.push(json!({ "id": format!("arc{i}"), "kind": "arc" }));
        for (id, a, b) in [("c", &line, &arc), ("copy", &arc, &line)] {
            let end = |curve: &String| {
                let key = if *curve == line { "end" } else { "start" };
                format!("{curve}{key}")
            };
            rows.push(
                json!({ "id": format!("{id}{i}"), "kind": "coincident", "a": end(a), "b": end(b) }),
            );
            unused.push(format!("{id}{i}"));
        }
        rows.push(json!({ "id": format!("t{i}"), "kind": "tangent", "a": line, "b": arc }));
        rows.push(json!({ "id": format!("r{i}"), "kind": "radius", "target": arc, "value": 5 }));
        rows.push(json!({
            "id": format!("d{i}"), "kind": "point_distance_x",
            "a": format!("{arc}center"), "b": format!("{line}end"), "value": 5
        }));
        unused.push(format!("t{i}"));
        unused.push(format!("r{i}"));
    }
    let mut doc = sketch_doc(json!(rows));
    doc["features"][0]["entities"] = json!(entities);
    let unused: Vec<&str> = unused.iter().map(String::as_str).collect();
    let start = std::time::Instant::now();
    remove_dangling_content(&mut doc, &plan("sk1", &[], &unused));
    let took = start.elapsed();
    assert_eq!(constraint_ids(&doc).len(), 4 * links);
    assert!(took.as_secs() < 20, "took {took:?}");
}

#[test]
fn a_constraint_that_goes_with_an_empty_element_reads_nothing() {
    let rows = json!([
        projection("proj_x1", "$x1"),
        { "id": "c_contact", "kind": "coincident", "a": "$l1end", "b": "$s1start" },
        { "id": "t_x", "kind": "tangent", "a": "$x1", "b": "$a1" },
        { "id": "d_x", "kind": "point_distance_x", "a": "$x1start", "b": "$a1start", "value": 2 },
    ]);
    assert!(left_after(&rows, &["c_contact"]).is_empty());
}

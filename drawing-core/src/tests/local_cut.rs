//! A local cut in the document: what is stored, what is refused, and what goes
//! with its view.

use serde_json::{json, Value};

use super::{
    base_view_feature, doc_value, document, exec_ok, note_feature, projected_feature, refusal,
    session, sheet_feature, DrawingSession,
};
use crate::context::DrawingContext;
use crate::doc::local_cut::MAX_CORNERS;
use crate::doc::DrawingDoc;
use doc_core::document::Document;

fn with_view() -> DrawingSession {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "label": "Bracket", "orientation": {"named": "front"}, "at": [140.0, 160.0]
        }),
    );
    session
}

fn loop_points() -> Value {
    json!([[0.0, 0.0], [20.0, -2.0], [24.0, 12.0], [2.0, 14.0]])
}

fn add(id: &str, view: &str, boundary: Value, depth: Value) -> Value {
    json!({
        "type": "add_local_cut", "id": id, "view": view, "boundary": boundary, "depth": depth
    })
}

fn feature(session: &DrawingSession, id: &str) -> Value {
    doc_value(session)["features"]
        .as_array()
        .expect("the features are a list")
        .iter()
        .find(|feature| feature["id"] == id)
        .expect("the feature is there")
        .clone()
}

#[test]
fn a_local_cut_round_trips() {
    let mut session = with_view();
    exec_ok(&mut session, add("c1", "@v1", loop_points(), json!(3.5)));
    let mut second = add(
        "c2",
        "@v1",
        json!([[30.0, 0.0], [40.0, 0.0], [40.0, 10.0]]),
        json!(4.5),
    );
    second["uncut"] = json!(["b1"]);
    exec_ok(&mut session, second);
    assert_eq!(
        feature(&session, "c1"),
        json!({
            "kind": "local_cut", "id": "c1",
            "local_cut": {
                "view": "@v1", "boundary": loop_points(), "depth": 3.5
            }
        })
    );
    assert_eq!(
        feature(&session, "c2"),
        json!({
            "kind": "local_cut", "id": "c2",
            "local_cut": {
                "view": "@v1", "boundary": [[30.0, 0.0], [40.0, 0.0], [40.0, 10.0]],
                "depth": 4.5, "uncut": ["b1"]
            }
        })
    );
    let stored = doc_value(&session);
    let read: DrawingDoc = serde_json::from_value(stored.clone()).expect("the drawing reads");
    assert_eq!(serde_json::to_value(&read).unwrap(), stored);
    assert_eq!(read.validate(&DrawingContext::standard()), Vec::new());
    assert_eq!(read.label_for("c2"), "local cut 2");
}

#[test]
fn a_border_takes_three_or_more_straight_corners() {
    let mut session = with_view();
    // Three corners and a concave N-gon are both usable borders.
    exec_ok(
        &mut session,
        add(
            "c1",
            "@v1",
            json!([[0.0, 0.0], [10.0, 0.0], [0.0, 10.0]]),
            json!(1.0),
        ),
    );
    let concave = json!([
        [0.0, 0.0],
        [30.0, 0.0],
        [30.0, 30.0],
        [20.0, 30.0],
        [19.0, 12.0],
        [11.0, 12.0],
        [10.0, 30.0],
        [0.0, 30.0]
    ]);
    exec_ok(&mut session, add("c2", "@v1", concave, json!(1.0)));
}

#[test]
fn a_border_that_is_no_area_is_refused() {
    let mut session = with_view();
    let mut refused =
        |boundary: Value| refusal(&mut session, add("c1", "@v1", boundary, json!(1.0)));
    let eight = json!([[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0]]);
    assert_eq!(refused(eight), "The border crosses itself.");
    let two = json!([[0.0, 0.0], [10.0, 10.0]]);
    assert_eq!(refused(two), "The border needs at least three points.");
    let repeated = json!([[0.0, 0.0], [0.0, 0.0], [10.0, 0.0], [0.0, 10.0]]);
    assert_eq!(
        refused(repeated),
        "Two neighbouring border points lie on each other."
    );
    let line = json!([[0.0, 0.0], [10.0, 0.0], [25.0, 0.0]]);
    assert_eq!(refused(line), "The border encloses no area.");
    let many: Vec<[f64; 2]> = (0..=MAX_CORNERS)
        .map(|i| {
            let angle = std::f64::consts::TAU * i as f64 / (MAX_CORNERS + 1) as f64;
            [angle.cos() * 10.0, angle.sin() * 10.0]
        })
        .collect();
    assert_eq!(
        refused(json!(many)),
        format!("The border has more than {MAX_CORNERS} points.")
    );
}

#[test]
fn a_depth_is_greater_than_zero() {
    let mut session = with_view();
    let boundary = loop_points();
    let mut refused =
        |depth: Value| refusal(&mut session, add("c1", "@v1", boundary.clone(), depth));
    assert_eq!(refused(json!(0.0)), "the depth must be greater than zero");
    assert_eq!(refused(json!(-2.0)), "the depth must be greater than zero");
    exec_ok(&mut session, add("c1", "@v1", boundary.clone(), json!(0.5)));
    let set = |depth: Value| json!({"type": "set_local_cut_field", "target": "@c1", "field": "depth", "value": depth});
    assert_eq!(
        refusal(&mut session, set(json!(0.0))),
        "the depth must be greater than zero"
    );
    assert_eq!(
        refusal(&mut session, set(json!(-1.0))),
        "the depth must be greater than zero"
    );
    exec_ok(&mut session, set(json!(2.0)));
    assert_eq!(feature(&session, "c1")["local_cut"]["depth"], json!(2.0));
}

#[test]
fn a_non_finite_depth_is_refused_by_validation() {
    let mut doc: DrawingDoc = serde_json::from_value(document(vec![
        sheet_feature("s1"),
        base_view_feature("v1", "@s1"),
        json!({
            "kind": "local_cut", "id": "c1",
            "local_cut": {"view": "@v1", "boundary": loop_points(), "depth": 1.0}
        }),
    ]))
    .expect("the drawing parses");
    if let Some(crate::DrawingFeature::LocalCut { local_cut, .. }) = doc.feature_mut("c1") {
        local_cut.depth = f64::NAN;
    }
    let found: Vec<String> = doc
        .validate(&DrawingContext::standard())
        .into_iter()
        .map(|finding| finding.message)
        .collect();
    assert_eq!(found, ["local cut 1 has a depth that is not finite"]);
    if let Some(crate::DrawingFeature::LocalCut { local_cut, .. }) = doc.feature_mut("c1") {
        local_cut.depth = 0.0;
    }
    let found: Vec<String> = doc
        .validate(&DrawingContext::standard())
        .into_iter()
        .map(|finding| finding.message)
        .collect();
    assert_eq!(
        found,
        ["local cut 1 has a depth that is not greater than zero"]
    );
}

#[test]
fn a_local_cut_belongs_to_a_base_or_projected_view() {
    let mut session = with_view();
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "above", "offset": 90.0}),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_section_view", "id": "v3", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 0.0},
            "from": "right", "offset": 80.0
        }),
    );
    let boundary = loop_points();
    exec_ok(&mut session, add("c1", "@v2", boundary.clone(), json!(2.0)));
    assert_eq!(
        refusal(&mut session, add("c2", "@v3", boundary.clone(), json!(2.0))),
        "a local cut is made in a base or projected view"
    );
    assert_eq!(
        refusal(&mut session, add("c2", "@gone", boundary, json!(2.0))),
        "that view is not in the drawing"
    );
}

#[test]
fn each_field_is_set_on_its_own() {
    let mut session = with_view();
    exec_ok(&mut session, add("c1", "@v1", loop_points(), json!(2.0)));
    let set = |field: &str, value: Value| json!({"type": "set_local_cut_field", "target": "@c1", "field": field, "value": value});
    exec_ok(
        &mut session,
        set("boundary", json!([[0.0, 0.0], [5.0, 0.0], [5.0, 5.0]])),
    );
    exec_ok(&mut session, set("depth", json!(7.0)));
    exec_ok(&mut session, set("uncut", json!({"uncut": ["b2"]})));
    assert_eq!(
        feature(&session, "c1")["local_cut"],
        json!({
            "view": "@v1", "boundary": [[0.0, 0.0], [5.0, 0.0], [5.0, 5.0]],
            "depth": 7.0, "uncut": ["b2"]
        })
    );
    exec_ok(&mut session, set("uncut", json!({"uncut": []})));
    assert!(feature(&session, "c1")["local_cut"].get("uncut").is_none());
    let eight = json!([[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0]]);
    assert_eq!(
        refusal(&mut session, set("boundary", eight)),
        "The border crosses itself."
    );
    assert_eq!(
        refusal(&mut session, set("depth", json!({"uncut": ["b2"]}))),
        "that value is not valid for that field"
    );
}

#[test]
fn deleting_a_view_deletes_its_cuts() {
    let mut session = with_view();
    exec_ok(&mut session, add("c1", "@v1", loop_points(), json!(2.0)));
    assert_eq!(
        refusal(
            &mut session,
            json!({"type": "delete_feature", "target": "@v1", "cascade": false})
        ),
        "Bracket 1 has 1 local cut"
    );
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@v1", "cascade": true}),
    );
    assert_eq!(doc_value(&session)["features"].as_array().unwrap().len(), 1);
}

#[test]
fn a_duplicated_view_brings_its_cuts() {
    let mut session = with_view();
    exec_ok(&mut session, add("c1", "@v1", loop_points(), json!(2.0)));
    let applied = exec_ok(
        &mut session,
        json!({"type": "duplicate_feature", "target": "@v1", "id": "v5", "offset": [20.0, 0.0]}),
    );
    assert_eq!(applied.created[0], "v5", "the view is named first");
    assert_eq!(applied.created.len(), 2);
    let copy = feature(&session, &applied.created[1]);
    let mut expected = feature(&session, "c1")["local_cut"].clone();
    expected["view"] = json!("@v5");
    assert_eq!(copy["local_cut"], expected);
}

#[test]
fn a_file_with_a_broken_cut_is_refused_by_name() {
    let cut = |id: &str, view: &str, boundary: Value| {
        json!({
            "kind": "local_cut", "id": id,
            "local_cut": {"view": view, "boundary": boundary, "depth": 1.0}
        })
    };
    let doc: DrawingDoc = serde_json::from_value(document(vec![
        sheet_feature("s1"),
        base_view_feature("v1", "@s1"),
        projected_feature("v2", "@v1", "above", 60.0),
        note_feature("n1", json!({"view": "@v1"})),
        cut("c1", "@gone", loop_points()),
        cut("c2", "@n1", loop_points()),
        cut(
            "c3",
            "@v2",
            json!([[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0]]),
        ),
    ]))
    .expect("the drawing parses");
    let found: Vec<String> = doc
        .validate(&DrawingContext::standard())
        .into_iter()
        .map(|finding| finding.message)
        .collect();
    assert_eq!(
        found,
        [
            "local cut 1 cuts a view that is not in the drawing",
            "local cut 2 cuts a feature that is not a base or projected view",
            "local cut 3 has a border that cannot be used: The border crosses itself.",
        ]
    );
}

#[test]
fn a_lenient_load_skips_an_old_cut_and_keeps_the_view() {
    let old = json!({
        "kind": "local_cut", "id": "c1",
        "local_cut": {
            "view": "@v1",
            "boundary": {"points": loop_points()},
            "depth": {"type": "at", "depth": 2.0},
            "last": 2.0
        }
    });
    let value = document(vec![
        sheet_feature("s1"),
        base_view_feature("v1", "@s1"),
        old,
    ]);
    let loaded = doc_core::load::load_skipping::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the lenient load opens");
    assert!(loaded.diagnostics.is_empty(), "{:?}", loaded.diagnostics);
    assert_eq!(loaded.doc.features.len(), 2);
    assert_eq!(loaded.skipped.len(), 1);
    assert_eq!(loaded.skipped[0].name, "local cut 1");
    assert_eq!(loaded.skipped[0].kind.as_deref(), Some("local_cut"));
    assert!(loaded.skipped[0].reason.contains("invalid type"));

    let labelled = json!({
        "kind": "local_cut", "id": "c1", "label": "Corner window",
        "local_cut": {
            "view": "@v1",
            "boundary": {"rect": [[0.0, 0.0], [5.0, 5.0]]},
            "depth": {"type": "through", "anchor": {"ref": "q1", "role": "center"}}
        }
    });
    let value = document(vec![
        sheet_feature("s1"),
        base_view_feature("v1", "@s1"),
        labelled,
    ]);
    let loaded = doc_core::load::load_skipping::<DrawingDoc>(value, &DrawingContext::standard())
        .expect("the labelled old cut is skipped");
    assert_eq!(loaded.skipped.len(), 1);
    assert_eq!(loaded.skipped[0].name, "Corner window");
}

#[test]
fn an_old_cut_is_refused_by_name_not_as_a_parse_error() {
    let old = json!({
        "kind": "local_cut", "id": "c1",
        "local_cut": {
            "view": "@v1",
            "boundary": {"points": loop_points()},
            "depth": {"type": "at", "depth": 2.0},
            "last": 2.0
        }
    });
    let value = document(vec![
        sheet_feature("s1"),
        base_view_feature("v1", "@s1"),
        old,
    ]);
    let error = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect_err("the old cut is refused");
    assert!(
        error
            .message
            .starts_with("document cannot be read: local cut 1:"),
        "{}",
        error.message
    );
    assert!(error.message.contains("invalid type"), "{}", error.message);
    let labelled = json!({
        "kind": "local_cut", "id": "c1", "label": "Corner window",
        "local_cut": {
            "view": "@v1",
            "boundary": {"rect": [[0.0, 0.0], [5.0, 5.0]]},
            "depth": {"type": "through", "anchor": {"ref": "q1", "role": "center"}}
        }
    });
    let value = document(vec![
        sheet_feature("s1"),
        base_view_feature("v1", "@s1"),
        labelled,
    ]);
    let error = doc_core::load::<DrawingDoc>(value, &DrawingContext::standard())
        .expect_err("the old cut is refused");
    assert!(
        error
            .message
            .starts_with("document cannot be read: Corner window:"),
        "{}",
        error.message
    );
}

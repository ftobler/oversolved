//! A local cut in the document: what is stored, what is refused, and what goes
//! with its view.

use serde_json::{json, Value};

use super::{
    base_view_feature, doc_value, document, exec, exec_ok, note_feature, projected_feature,
    refusal, session, sheet_feature, DrawingSession,
};
use crate::context::DrawingContext;
use crate::doc::DrawingDoc;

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

fn add(id: &str, view: &str, boundary: Value) -> Value {
    json!({
        "type": "add_local_cut", "id": id, "view": view, "boundary": boundary,
        "depth": {"type": "through", "anchor": {"ref": "q1", "role": "axis"}}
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
    exec_ok(
        &mut session,
        add("c1", "@v1", json!({"points": loop_points()})),
    );
    let mut second = add("c2", "@v1", json!({"rect": [[30.0, 0.0], [40.0, 10.0]]}));
    second["depth"] = json!({"type": "at", "depth": 4.5});
    second["uncut"] = json!(["b1"]);
    exec_ok(&mut session, second);
    assert_eq!(
        feature(&session, "c1"),
        json!({
            "kind": "local_cut", "id": "c1",
            "local_cut": {
                "view": "@v1", "boundary": {"points": loop_points()},
                "depth": {"type": "through", "anchor": {"ref": "q1", "role": "axis"}}
            }
        })
    );
    assert_eq!(
        feature(&session, "c2"),
        json!({
            "kind": "local_cut", "id": "c2",
            "local_cut": {
                "view": "@v1", "boundary": {"rect": [[30.0, 0.0], [40.0, 10.0]]},
                "depth": {"type": "at", "depth": 4.5}, "uncut": ["b1"]
            }
        })
    );
    let stored = doc_value(&session);
    let read: DrawingDoc = serde_json::from_value(stored.clone()).expect("the drawing reads");
    assert_eq!(serde_json::to_value(&read).unwrap(), stored);
    use doc_core::document::Document;
    assert_eq!(read.validate(&DrawingContext::standard()), Vec::new());
    assert_eq!(read.label_for("c2"), "local cut 2");
}

#[test]
fn a_border_that_is_no_area_is_refused() {
    let mut session = with_view();
    let mut refused = |boundary: Value| refusal(&mut session, add("c1", "@v1", boundary));
    let eight = json!({"points": [[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0]]});
    assert_eq!(refused(eight), "The border crosses itself.");
    let two = json!({"points": [[0.0, 0.0], [10.0, 10.0]]});
    assert_eq!(refused(two), "The border needs at least three points.");
    let repeated = json!({"points": [[0.0, 0.0], [0.0, 0.0], [10.0, 0.0], [0.0, 10.0]]});
    assert_eq!(
        refused(repeated),
        "Two neighbouring border points lie on each other."
    );
    let line = json!({"points": [[0.0, 0.0], [10.0, 0.0], [25.0, 0.0]]});
    assert_eq!(refused(line), "The border encloses no area.");
    let flat = json!({"rect": [[0.0, 0.0], [10.0, 0.0]]});
    assert_eq!(refused(flat), "The border encloses no area.");
}

#[test]
fn a_strongly_bent_border_is_not_called_a_crossing() {
    let mut session = with_view();
    // A hook: the border runs round a notch without touching itself.
    let hook = json!({"points": [
        [0.0, 0.0], [30.0, 0.0], [30.0, 30.0], [20.0, 30.0],
        [19.0, 12.0], [11.0, 12.0], [10.0, 30.0], [0.0, 30.0]
    ]});
    exec_ok(&mut session, add("c1", "@v1", hook));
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
    let boundary = json!({"points": loop_points()});
    exec_ok(&mut session, add("c1", "@v2", boundary.clone()));
    assert_eq!(
        refusal(&mut session, add("c2", "@v3", boundary.clone())),
        "a local cut is made in a base or projected view"
    );
    assert_eq!(
        refusal(&mut session, add("c2", "@gone", boundary)),
        "that view is not in the drawing"
    );
}

#[test]
fn each_field_is_set_on_its_own() {
    let mut session = with_view();
    exec_ok(
        &mut session,
        add("c1", "@v1", json!({"points": loop_points()})),
    );
    let set = |field: &str, value: Value| json!({"type": "set_local_cut_field", "target": "@c1", "field": field, "value": value});
    exec_ok(
        &mut session,
        set("boundary", json!({"rect": [[0.0, 0.0], [5.0, 5.0]]})),
    );
    exec_ok(
        &mut session,
        set("depth", json!({"type": "at", "depth": -3.0})),
    );
    exec_ok(&mut session, set("uncut", json!({"uncut": ["b2"]})));
    assert_eq!(
        feature(&session, "c1")["local_cut"],
        json!({
            "view": "@v1", "boundary": {"rect": [[0.0, 0.0], [5.0, 5.0]]},
            "depth": {"type": "at", "depth": -3.0}, "uncut": ["b2"]
        })
    );
    exec_ok(&mut session, set("uncut", json!({"uncut": []})));
    assert!(feature(&session, "c1")["local_cut"].get("uncut").is_none());
    let eight = json!({"points": [[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0]]});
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
    exec_ok(
        &mut session,
        add("c1", "@v1", json!({"points": loop_points()})),
    );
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
    exec_ok(
        &mut session,
        add("c1", "@v1", json!({"points": loop_points()})),
    );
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
fn an_assembly_depth_names_its_instance() {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "asm-demo", "kind": "assembly"},
            "orientation": {"named": "front"}, "at": [140.0, 160.0]
        }),
    );
    let boundary = json!({"points": loop_points()});
    assert_eq!(
        refusal(&mut session, add("c1", "@v1", boundary.clone())),
        "an anchor in an assembly view needs an instance"
    );
    let mut named = add("c1", "@v1", boundary);
    named["depth"]["anchor"]["instance"] = json!("top/arm");
    exec(&mut session, named).expect("the named depth is accepted");
}

#[test]
fn a_file_with_a_broken_cut_is_refused_by_name() {
    use doc_core::document::Document;
    let cut = |id: &str, view: &str, boundary: Value| {
        json!({
            "kind": "local_cut", "id": id,
            "local_cut": {"view": view, "boundary": boundary, "depth": {"type": "at", "depth": 0.0}}
        })
    };
    let doc: DrawingDoc = serde_json::from_value(document(vec![
        sheet_feature("s1"),
        base_view_feature("v1", "@s1"),
        projected_feature("v2", "@v1", "above", 60.0),
        note_feature("n1", json!({"view": "@v1"})),
        cut("c1", "@gone", json!({"points": loop_points()})),
        cut("c2", "@n1", json!({"points": loop_points()})),
        cut(
            "c3",
            "@v2",
            json!({"points": [[0.0, 0.0], [10.0, 10.0], [10.0, 0.0], [0.0, 10.0]]}),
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

//! A lost dimension across the engine boundary: the state it is drawn from
//! travels only in the save text, and every export prints it in red.

use doc_wasm::drawing::DrawingEngine;
use serde_json::{json, Value};

fn read(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_else(|error| panic!("{error}: {text}"))
}

fn execute(engine: &mut DrawingEngine, mutation: Value) {
    let result = read(&engine.execute(&mutation.to_string()));
    assert_eq!(result["ok"], true, "{result}");
}

fn project(engine: &mut DrawingEngine) {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../drawing-core/tests/fixtures/box-hole-front.dvp"
    );
    let bytes = std::fs::read(path).expect("the fixture reads");
    let requests = read(&engine.projection_requests());
    let key = requests[0]["key"].as_str().expect("a key").to_string();
    let result = read(&engine.set_projection(&key, "g1", &bytes));
    assert_eq!(result["ok"], true, "{result}");
}

fn answer(engine: &mut DrawingEngine, query: &str, status: &str) {
    let mut row = json!({"query": query, "status": status});
    if status == "resolved" {
        row["minted"] = json!(query);
    }
    let result = read(&engine.set_resolutions("part-demo", "g1", &json!([row]).to_string()));
    assert_eq!(result["ok"], true, "{result}");
}

/// A front view with the width (d1) and the height (d2) of a box, and the
/// query of the edge d1 measures.
fn drawing() -> (DrawingEngine, String) {
    let mut engine = DrawingEngine::new_default(7);
    execute(
        &mut engine,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [200, 150]
        }),
    );
    project(&mut engine);
    let mut refs = Vec::new();
    for (id, orientation, along, text_at) in [
        ("d1", "horizontal", "view_x", [4, -20]),
        ("d2", "vertical", "view_y", [-30, 4]),
    ] {
        let found = read(&engine.select_anchors(
            "v1",
            &json!({"source": "edge", "orientation": orientation, "longest": true}).to_string(),
        ));
        let anchor = found[0].clone();
        let query = anchor["ref"].as_str().expect("a ref").to_string();
        answer(&mut engine, &query, "resolved");
        execute(
            &mut engine,
            json!({
                "type": "add_dimension", "id": id, "view": "@v1", "kind": "linear",
                "along": along, "a": anchor, "text_at": text_at
            }),
        );
        refs.push(query);
    }
    let rows = read(&engine.dimensions());
    assert_eq!(rows[0]["status"], "ok", "{rows}");
    assert_eq!(rows[1]["status"], "ok", "{rows}");
    (engine, refs.remove(0))
}

fn feature(doc: &Value, id: &str) -> Value {
    doc["features"]
        .as_array()
        .expect("features")
        .iter()
        .find(|feature| feature["id"] == id)
        .cloned()
        .unwrap_or_else(|| panic!("no {id} in {doc}"))
}

#[test]
fn measuring_moves_neither_the_version_the_hash_nor_the_history() {
    let (mut engine, query) = drawing();
    let state = |engine: &mut DrawingEngine| {
        (
            engine.version(),
            engine.doc_hash(),
            engine.doc_json(),
            engine.history_json(),
        )
    };
    let before = state(&mut engine);
    engine.derive();
    answer(&mut engine, &query, "unresolved");
    engine.derive();
    let saved = read(&engine.saved_json());
    assert_eq!(state(&mut engine), before);
    assert!(!engine.doc_json().contains("\"last\""));
    assert!(feature(&saved, "d1")["dimension"]["last"].is_object());

    // The save text opens as the same authored drawing.
    let mut reopened = DrawingEngine::open(&saved.to_string(), 7).expect("the save opens");
    assert_eq!(reopened.doc_hash(), before.1);
    assert_eq!(
        read(&reopened.saved_json()),
        saved,
        "a second save keeps it"
    );
}

#[test]
fn an_undone_delete_brings_the_lost_dimension_back() {
    let (mut engine, query) = drawing();
    answer(&mut engine, &query, "unresolved");
    let group = |engine: &mut DrawingEngine| {
        read(&engine.render("interactive").expect("the render"))
            .as_array()
            .expect("groups")
            .iter()
            .find(|group| group["key"] == "dimensions:v1")
            .expect("the dimensions group")["svg"]
            .clone()
    };
    let lost = group(&mut engine);
    execute(
        &mut engine,
        json!({"type": "delete_feature", "target": "@d1", "cascade": false}),
    );
    assert_ne!(group(&mut engine), lost);
    assert!(engine.undo());
    assert_eq!(group(&mut engine), lost);
}

#[test]
fn a_lost_dimension_says_so_once_and_names_what_to_do() {
    let (mut engine, query) = drawing();
    answer(&mut engine, &query, "unresolved");
    let rows = read(&engine.dimensions());
    assert_eq!(rows[0]["status"], "error");
    assert!(rows[0].get("value").is_none() && rows[0].get("text").is_none());
    assert_eq!(
        rows[0]["message"],
        "Dimension 1 in Base view 1 lost its reference. \
         Drag its lost side to a new place, or delete it."
    );
}

fn drawn(engine: &mut DrawingEngine) -> String {
    read(&engine.render("interactive").expect("the render"))
        .as_array()
        .expect("groups")
        .iter()
        .find(|group| group["key"] == "dimensions:v1")
        .expect("the dimensions group")["svg"]
        .to_string()
}

#[test]
fn a_first_repair_keeps_the_picture_and_stays_out_of_the_history() {
    let (mut engine, lost) = drawing();
    answer(&mut engine, &lost, "unresolved");
    let picture = drawn(&mut engine);
    let shapes = read(&engine.grab_shapes("d1"));
    assert_eq!(shapes["points"][0]["slot"], "a", "{shapes}");
    let kept = shapes["points"][0]["keeps"].clone();
    assert_eq!(kept, json!({"ref": lost, "role": "end"}));
    assert_eq!(engine.grab_shapes("s1"), "null");

    // The upright edge that d2 measures is still good.
    let upright = feature(&read(&engine.doc_json()), "d2")["dimension"]["a"]["ref"].clone();
    let before = (engine.version(), engine.doc_hash(), engine.history_json());
    let drag = engine.begin("preview").expect("a preview");
    for (which, anchor) in [("b", kept), ("a", json!({"ref": upright, "role": "start"}))] {
        let mutation = json!({
            "type": "reattach_anchor", "target": "@d1", "which": which, "anchor": anchor,
        });
        let result = read(&engine.preview(&mutation.to_string()));
        assert_eq!(result["ok"], true, "{result}");
    }
    assert_eq!(drawn(&mut engine), picture, "the other side is still lost");
    assert!(!engine.doc_json().contains("\"last\""));
    let points = read(&engine.grab_shapes("d1"))["points"].clone();
    assert_eq!(points.as_array().map(Vec::len), Some(2), "{points}");

    engine.cancel(&drag);
    assert_eq!(drawn(&mut engine), picture);
    assert_eq!(
        (engine.doc_hash(), engine.history_json()),
        (before.1, before.2)
    );
}

#[test]
fn every_export_prints_a_lost_dimension_red_and_names_it() {
    let (mut engine, query) = drawing();
    let ink = engine.export_svg("s1").expect("the svg");
    assert!(!ink.contains("#d00000"));
    assert_eq!(engine.export_notes(), "[]");
    let plain_dxf = String::from_utf8(engine.export_dxf("s1", None).expect("the dxf")).unwrap();

    answer(&mut engine, &query, "unresolved");
    let note = json!([
        "Dimension 1 in Base view 1 is no longer valid; it is printed in red as it last was."
    ]);

    let svg = engine.export_svg("s1").expect("the svg");
    assert_eq!(read(&engine.export_notes()), note);
    assert_eq!(
        svg.replace("#d00000", "#000000"),
        ink,
        "the same shapes in the same places"
    );
    // Two extension lines, the dimension line, two arrowheads and the text.
    let red = svg.lines().filter(|line| line.contains("#d00000"));
    assert_eq!(red.count(), 6);

    let pdf = String::from_utf8_lossy(&engine.export_pdf().expect("the pdf")).into_owned();
    assert_eq!(read(&engine.export_notes()), note);
    assert_eq!(
        pdf.matches(" 0 0 RG\n").count(),
        6 + 1,
        "six shapes and the page's black"
    );
    assert_eq!(pdf.matches("\nQ\n").count(), 6 + 1);

    let dxf = String::from_utf8(engine.export_dxf("s1", None).expect("the dxf")).unwrap();
    assert_eq!(read(&engine.export_notes()), note);
    assert_eq!(dxf.matches("\n62\n1\n").count(), 6);
    assert_eq!(
        dxf.replace("\n62\n1\n", "\n"),
        plain_dxf,
        "every entity keeps its layer"
    );

    let layers = |names: Value| names.to_string();
    for printed in ["DIM", "text"] {
        engine
            .export_dxf("s1", Some(&layers(json!([printed]))))
            .expect("the dxf");
        assert_eq!(read(&engine.export_notes()), note, "{printed}");
    }
    engine
        .export_dxf("s1", Some(&layers(json!(["VISIBLE"]))))
        .expect("the dxf");
    assert_eq!(engine.export_notes(), "[]", "the filter left it out");
}

//! Shared helpers for the drawing document unit tests.

mod angle_sectors;
mod annotate;
mod axis;
mod detail;
mod document;
mod duplicate;
mod extension_lines;
mod grab;
mod knurl;
mod last_good;
mod line_options;
mod linear_diameter;
mod local_cut;
mod local_cut_view;
mod model_space;
mod mutations;
mod note;
mod outline;
mod section;
mod section_edge;
mod section_ends;
mod section_labels;
mod section_line;
mod section_tool;
mod thread;
mod view_label;

use serde_json::{json, Value};

use doc_core::document::Applied;
use doc_core::hash::doc_hash_of;
use doc_core::refusal::Refusal;
use doc_core::session::Session;

use crate::context::DrawingContext;
use crate::doc::DrawingDoc;
use crate::mutations::DrawingMutation;

type DrawingSession = Session<DrawingDoc, DrawingMutation>;

fn session() -> DrawingSession {
    Session::new(DrawingDoc::new_default(), DrawingContext::standard(), 7)
}

fn session_from(doc: DrawingDoc) -> DrawingSession {
    Session::new(doc, DrawingContext::standard(), 7)
}

fn exec(session: &mut DrawingSession, mutation: Value) -> Result<Applied, Refusal> {
    let mutation: DrawingMutation =
        serde_json::from_value(mutation).expect("the test mutation parses");
    session.execute(&mutation)
}

fn exec_ok(session: &mut DrawingSession, mutation: Value) -> Applied {
    exec(session, mutation).unwrap_or_else(|refusal| panic!("{}", refusal.message))
}

/// Assert a mutation is refused with the exact message, and that neither the
/// document hash nor the version moved.
fn refusal(session: &mut DrawingSession, mutation: Value) -> String {
    let before = doc_hash_of(session.doc());
    let version = session.version();
    let error = exec(session, mutation).expect_err("the mutation must be refused");
    assert_eq!(
        doc_hash_of(session.doc()),
        before,
        "a refusal changes nothing"
    );
    assert_eq!(
        session.version(),
        version,
        "a refusal does not bump the version"
    );
    error.message
}

fn doc_value(session: &DrawingSession) -> Value {
    serde_json::to_value(session.doc()).expect("the document serialises")
}

fn assert_doc(session: &DrawingSession, expected: Value) {
    assert_eq!(doc_value(session), expected);
}

fn sheet_feature(id: &str) -> Value {
    json!({
        "kind": "sheet",
        "id": id,
        "sheet": {
            "size": "A3",
            "orientation": "landscape",
            "scale": [1, 1],
            "title_block": {
                "title": "",
                "subtitle": "",
                "number": "",
                "revision": "",
                "material": "",
                "tolerances": "",
                "surface_finish": "",
                "drawn_by": "",
                "checked_by": "",
                "approved_by": ""
            }
        }
    })
}

/// The sheet a new drawing starts with: its title block already states the
/// general tolerance and the surface finish.
fn first_sheet_feature() -> Value {
    let mut feature = sheet_feature("s1");
    feature["sheet"]["title_block"]["tolerances"] = json!("ISO 2768-mK");
    feature["sheet"]["title_block"]["surface_finish"] = json!("Ra 3.2");
    feature
}

fn base_view_feature(id: &str, sheet: &str) -> Value {
    json!({
        "kind": "base_view",
        "id": id,
        "base_view": {
            "sheet": sheet,
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"},
            "at": [100.0, 100.0]
        }
    })
}

fn projected_feature(id: &str, parent: &str, from: &str, offset: f64) -> Value {
    json!({
        "kind": "projected_view",
        "id": id,
        "projected_view": {"parent": parent, "from": from, "offset": offset}
    })
}

fn note_feature(id: &str, attach: Value) -> Value {
    json!({
        "kind": "note",
        "id": id,
        "note": {"attach": attach, "at": [10.0, 10.0], "text": "A note", "leader": {"at": [0.0, 0.0]}}
    })
}

fn text_feature(id: &str, attach: Value) -> Value {
    json!({
        "kind": "text",
        "id": id,
        "text": {"attach": attach, "at": [10.0, 10.0], "text": "A text"}
    })
}

fn document(features: Vec<Value>) -> Value {
    json!({
        "oversolved": 1,
        "kind": "drawing",
        "features": features
    })
}

fn default_document() -> Value {
    document(vec![first_sheet_feature()])
}

fn ids(session: &DrawingSession) -> Vec<String> {
    session
        .doc()
        .features
        .iter()
        .map(|feature| feature.id().to_string())
        .collect()
}

//! The hidden and tangent line options a view draws with: the default, what a
//! projected or section view inherits, and that a stored choice survives a save.

use serde_json::json;

use super::{exec_ok, session, DrawingSession};
use crate::doc::features::TangentEdges;
use crate::doc::DrawingDoc;
use crate::layout::view_line_options;
use crate::style::{self, LineOptions};

/// A base view, a view projected from it and a section of it.
fn views() -> DrawingSession {
    let mut session = session();
    exec_ok(
        &mut session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-gearbox", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    exec_ok(
        &mut session,
        json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "right", "offset": 80}),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_section_view", "id": "v3", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 0},
            "from": "left", "offset": 80
        }),
    );
    session
}

fn set(session: &mut DrawingSession, view: &str, field: &str, value: serde_json::Value) {
    exec_ok(
        session,
        json!({"type": "set_view_field", "target": format!("@{view}"), "field": field, "value": value}),
    );
}

fn options(doc: &DrawingDoc, view: &str) -> LineOptions {
    view_line_options(doc)
        .into_iter()
        .find(|row| row.view == view)
        .unwrap_or_else(|| panic!("no line options for {view}"))
        .options
}

#[test]
fn a_view_that_never_chose_draws_its_tangent_edges_thin_and_leaves_hidden_lines_off() {
    let session = views();
    for view in ["v1", "v2", "v3"] {
        let options = options(session.doc(), view);
        assert_eq!(options.tangent_edges, TangentEdges::Thin, "{view}");
        // A visible smooth piece, the class a rounded corner's ends carry.
        assert_eq!(
            style::segment_style(0x05, options),
            Some(style::THIN),
            "{view}"
        );
        assert!(!options.hidden_lines, "{view}");
    }
}

#[test]
fn a_base_view_turned_on_is_followed_by_its_projected_view_but_not_its_section() {
    let mut session = views();
    set(&mut session, "v1", "hidden_lines", json!(true));
    assert!(options(session.doc(), "v1").hidden_lines);
    assert!(options(session.doc(), "v2").hidden_lines);
    assert!(!options(session.doc(), "v3").hidden_lines, "a cut view");
}

#[test]
fn a_projected_view_inherits_until_it_chooses_itself() {
    let mut session = views();
    set(&mut session, "v1", "tangent_edges", json!("hidden"));
    set(&mut session, "v1", "hidden_lines", json!(false));
    let inherited = options(session.doc(), "v2");
    assert_eq!(inherited.tangent_edges, TangentEdges::Hidden);
    assert!(!inherited.hidden_lines);
    assert_eq!(
        options(session.doc(), "v3").tangent_edges,
        TangentEdges::Hidden
    );

    set(&mut session, "v2", "tangent_edges", json!("visible"));
    set(&mut session, "v2", "hidden_lines", json!(true));
    let own = options(session.doc(), "v2");
    assert_eq!(own.tangent_edges, TangentEdges::Visible);
    assert!(own.hidden_lines);
    assert_eq!(
        options(session.doc(), "v1").tangent_edges,
        TangentEdges::Hidden
    );
}

#[test]
fn every_choice_draws_the_same_after_a_save_and_reopen() {
    for value in ["hidden", "thin", "visible"] {
        let mut session = views();
        set(&mut session, "v1", "tangent_edges", json!(value));
        let text = serde_json::to_string(session.doc()).expect("serialises");
        let reopened: DrawingDoc = serde_json::from_str(&text).expect("reopens");
        assert_eq!(
            view_line_options(&reopened),
            view_line_options(session.doc()),
            "{value}"
        );
    }
}

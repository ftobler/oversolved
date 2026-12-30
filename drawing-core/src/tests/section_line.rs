//! A section's cut line on its parent: the pick it carries, where it stays when
//! its target is lost, and the parts it does not cut.

use std::path::Path;

use export_2d::style::Colour;
use export_2d::Primitive;
use serde_json::{json, Value};

use crate::context::DrawingContext;
use crate::doc::DrawingDoc;
use crate::last_good::LastGood;
use crate::projection::{decode, EdgeGeom, Projection};
use crate::render::{
    projection_requests, projection_requests_recalling, projection_requests_with_store, Deriver,
    FeatureStatus, ProjectionRequest, ProjectionStore,
};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};

const GENERATION: &str = "g1";
const PICK: &str = "cl:v2";

fn fixture() -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/box-hole-front.dvp");
    decode(&std::fs::read(path).expect("the fixture reads")).expect("the fixture decodes")
}

/// The query of the fixture's hole and the view coordinate of its centre.
fn hole(projection: &Projection) -> (String, f64) {
    projection
        .edges
        .iter()
        .find_map(|edge| match &edge.geom {
            EdgeGeom::Circle { center, .. } => {
                Some((projection.edge_query(edge)?.to_string(), center[0]))
            }
            _ => None,
        })
        .expect("a hole")
}

fn through(query: &str) -> Value {
    json!({"type": "through", "orientation": "vertical", "anchor": {"ref": query, "role": "center"}})
}

fn drawing(line: Value) -> DrawingDoc {
    drawing_with(line, json!({}))
}

fn drawing_with(line: Value, extra: Value) -> DrawingDoc {
    let mut section =
        json!({"parent": "@v1", "line": line, "from": "right", "offset": 90.0, "letter": "A"});
    for (key, value) in extra.as_object().expect("the extra fields are an object") {
        section[key] = value.clone();
    }
    serde_json::from_value(super::document(vec![
        super::sheet_feature("s1"),
        super::base_view_feature("v1", "@s1"),
        json!({"kind": "section_view", "id": "v2", "section_view": section}),
    ]))
    .expect("the drawing parses")
}

fn answers(query: &str, status: ResolutionStatus) -> ResolutionStore {
    let mut store = ResolutionStore::default();
    store.merge(
        "part-demo",
        GENERATION,
        [ResolutionRow {
            query: query.to_string(),
            status,
            minted: (status == ResolutionStatus::Resolved).then(|| query.to_string()),
            instance: None,
            message: None,
        }],
    );
    store
}

fn parent_store(doc: &DrawingDoc, projection: &Projection) -> ProjectionStore {
    let mut store = ProjectionStore::default();
    let key = projection_requests(doc).remove(0).key;
    store.insert_decoded("v1", &key, GENERATION, projection.clone());
    store
}

fn section_of(requests: Vec<ProjectionRequest>) -> ProjectionRequest {
    requests
        .into_iter()
        .find(|request| request.view == "v2")
        .expect("the section asks")
}

fn line_of(deriver: &Deriver) -> Vec<Primitive> {
    deriver.model().views[0]
        .notes
        .primitives
        .iter()
        .filter(|primitive| primitive.style().pick.as_deref() == Some(PICK))
        .cloned()
        .collect()
}

/// The line and the labels at its ends, which all turn red together.
fn marks_of(deriver: &Deriver) -> Vec<Primitive> {
    deriver.model().views[0]
        .notes
        .primitives
        .iter()
        .filter(|primitive| {
            primitive
                .style()
                .pick
                .as_deref()
                .is_some_and(|pick| pick == PICK || pick == "sl:v2:start" || pick == "sl:v2:end")
        })
        .cloned()
        .collect()
}

fn status_of(deriver: &Deriver) -> FeatureStatus {
    deriver
        .model()
        .statuses
        .iter()
        .find(|row| row.id == "v2")
        .cloned()
        .expect("a section row")
}

#[test]
fn every_part_of_the_line_names_the_section() {
    let projection = fixture();
    let doc = drawing(json!({"type": "at", "orientation": "vertical", "position": 0.0}));
    let mut deriver = Deriver::new();
    let resolutions = ResolutionStore::default();
    deriver.update(&doc, &mut parent_store(&doc, &projection), &resolutions);

    let line = line_of(&deriver);
    let count = |wanted: fn(&Primitive) -> bool| line.iter().filter(|part| wanted(part)).count();
    // The thin line, its two thick ends and an arrow at each end; the two
    // labels are picks of their own.
    assert_eq!(count(|part| matches!(part, Primitive::Line { .. })), 3);
    assert_eq!(
        count(|part| matches!(part, Primitive::LwPolyline { .. })),
        2
    );
    assert_eq!(count(|part| matches!(part, Primitive::Text { .. })), 0);

    let info = deriver.model().pick_info(PICK).expect("the pick answers");
    assert_eq!(info["kind"], "section_line");
    assert_eq!(info["view"], "v2", "{info}");
    let Primitive::Line { a, b, .. } = &line[0] else {
        panic!("the thin line comes first");
    };
    assert_eq!(info["at"], json!([a[0], (a[1] + b[1]) * 0.5]));
}

#[test]
fn a_lost_line_stays_red_where_it_last_ran_and_keeps_cutting_there() {
    let projection = fixture();
    let (query, centre) = hole(&projection);
    let doc = drawing(through(&query));
    let mut store = parent_store(&doc, &projection);
    let mut deriver = Deriver::new();
    deriver.update(
        &doc,
        &mut store,
        &answers(&query, ResolutionStatus::Resolved),
    );
    let good = marks_of(&deriver);
    assert!(good.iter().all(|part| part.style().colour.is_none()));
    assert_eq!(status_of(&deriver).status, "pending");

    for status in [ResolutionStatus::Unresolved, ResolutionStatus::Ambiguous] {
        let lost = answers(&query, status);
        deriver.update(&doc, &mut store, &lost);
        let mut red = good.clone();
        for part in &mut red {
            part.style_mut().colour = Some(Colour::RED);
        }
        assert_eq!(marks_of(&deriver), red);
        let row = status_of(&deriver);
        assert_eq!(row.status, "error");
        assert_eq!(
            row.message.as_deref(),
            Some("Section line lost its target. Drag the line to a new place.")
        );
        let request = section_of(projection_requests_recalling(
            &doc,
            &store,
            &lost,
            deriver.last_good(),
        ));
        let origin = request.section.expect("still cut").origin;
        assert!((origin[0] - centre).abs() < 1e-9, "{origin:?}");
        assert!(!request.waiting);
    }
}

#[test]
fn a_lost_line_is_still_there_after_the_drawing_is_reopened() {
    let projection = fixture();
    let (query, centre) = hole(&projection);
    let doc = drawing(through(&query));
    let mut store = parent_store(&doc, &projection);
    let mut deriver = Deriver::new();
    deriver.update(
        &doc,
        &mut store,
        &answers(&query, ResolutionStatus::Resolved),
    );

    let saved = deriver.last_good().merged(&doc);
    let text = serde_json::to_value(&saved).expect("the save serialises");
    let last = text["features"][2]["section_view"]["last"].as_f64();
    assert!((last.expect("saved") - centre).abs() < 1e-9);

    let mut opened = saved;
    let last_good = LastGood::take_from(&mut opened);
    assert_eq!(opened, doc, "the authored drawing knows nothing of it");
    let lost = answers(&query, ResolutionStatus::Unresolved);
    let mut reopened = Deriver::with_last_good(last_good);
    reopened.update(&opened, &mut store, &lost);
    assert!(!line_of(&reopened).is_empty());

    // Another line is another question: it has no last place.
    let other = drawing(through("elsewhere"));
    let mut moved = Deriver::with_last_good(reopened.last_good().clone());
    moved.update(
        &other,
        &mut store,
        &answers("elsewhere", ResolutionStatus::Unresolved),
    );
    assert!(line_of(&moved).is_empty());
    assert_eq!(
        status_of(&moved).message.as_deref(),
        Some("Section line lost its target. Delete the section and cut again.")
    );
}

/// Two views that look alike share one projection, stored under one of them.
#[test]
fn a_view_with_a_twin_can_be_cut_too() {
    let projection = fixture();
    let doc: DrawingDoc = serde_json::from_value(super::document(vec![
        super::sheet_feature("s1"),
        super::base_view_feature("v1", "@s1"),
        super::base_view_feature("v3", "@s1"),
        json!({"kind": "section_view", "id": "v2", "section_view": {
            "parent": "@v1", "from": "right", "offset": 90.0,
            "line": {"type": "at", "orientation": "vertical", "position": 0.0},
        }}),
    ]))
    .expect("the drawing parses");
    let mut store = ProjectionStore::default();
    let requests = projection_requests(&doc);
    assert_eq!(requests[0].key, requests[1].key);
    store.insert_decoded("v3", &requests[1].key, GENERATION, projection);
    let none = ResolutionStore::default();
    let request = section_of(projection_requests_with_store(&doc, &store, &none));
    assert!(request.section.is_some());
}

#[test]
fn a_waiting_section_does_not_borrow_the_picture_of_an_uncut_view() {
    let projection = fixture();
    let (query, _) = hole(&projection);
    let requests = projection_requests(&drawing(through(&query)));
    let mut value = serde_json::to_value(drawing(through(&query))).expect("serialises");
    value["features"][2] = json!({
        "kind": "projected_view", "id": "v2",
        "projected_view": {"parent": "@v1", "from": "right", "offset": 90.0},
    });
    let uncut: DrawingDoc = serde_json::from_value(value).expect("the drawing parses");
    let twin = section_of(projection_requests(&uncut));
    assert_eq!(requests[1].frame, twin.frame);
    assert_ne!(requests[1].key, twin.key);
}

#[test]
fn a_section_without_a_line_waits_instead_of_asking_for_the_whole_part() {
    let projection = fixture();
    let (query, _) = hole(&projection);
    let doc = drawing(through(&query));
    let store = parent_store(&doc, &projection);
    let waiting = |store: &ProjectionStore, resolutions: &ResolutionStore| {
        let requests = projection_requests_with_store(&doc, store, resolutions);
        assert!(!requests[0].waiting, "the parent never waits");
        let request = section_of(requests);
        assert_eq!(request.anchors.len(), 1, "its anchor is still asked for");
        request.waiting
    };
    let none = ResolutionStore::default();
    assert!(waiting(&ProjectionStore::default(), &none));
    assert!(waiting(&store, &none));
    assert!(waiting(
        &store,
        &answers(&query, ResolutionStatus::Unresolved)
    ));
    assert!(!waiting(
        &store,
        &answers(&query, ResolutionStatus::Resolved)
    ));
}

#[test]
fn the_uncut_parts_are_part_of_the_request_and_of_its_key() {
    let projection = fixture();
    let line = json!({"type": "at", "orientation": "vertical", "position": 0.0});
    let request = |extra: Value| {
        let doc = drawing_with(line.clone(), extra);
        let store = parent_store(&doc, &projection);
        section_of(projection_requests_with_store(
            &doc,
            &store,
            &ResolutionStore::default(),
        ))
    };
    let plain = request(json!({}));
    let bolt = request(json!({"uncut": ["bolt"]}));
    let gone = request(json!({"uncut": ["no-such-part"]}));
    assert_ne!(plain.key, bolt.key);
    assert_ne!(bolt.key, gone.key);
    let text = |request: &ProjectionRequest| {
        serde_json::to_value(request).expect("the request serialises")["section"].clone()
    };
    assert!(text(&plain).get("uncut").is_none(), "{}", text(&plain));
    assert_eq!(text(&bolt)["uncut"], json!(["bolt"]));
    assert_eq!(request(json!({"uncut": []})).key, plain.key);
}

#[test]
fn the_uncut_field_is_set_replaced_and_cleared_through_its_mutation() {
    let doc = drawing(json!({"type": "at", "orientation": "vertical", "position": 0.0}));
    let mut session = super::DrawingSession::new(doc, DrawingContext::standard(), 7);
    let mut set = |value: Value| {
        let mutation =
            json!({"type": "set_section_field", "target": "@v2", "field": "uncut", "value": value});
        super::exec_ok(&mut session, mutation);
        super::doc_value(&session)["features"][2]["section_view"]
            .get("uncut")
            .cloned()
    };
    assert_eq!(
        set(json!({"uncut": ["a", "b/c"]})),
        Some(json!(["a", "b/c"]))
    );
    assert_eq!(set(json!({"uncut": ["a"]})), Some(json!(["a"])));
    assert_eq!(set(json!({"uncut": []})), None);
    set(json!({"uncut": ["a"]}));
    assert_eq!(set(Value::Null), None);
}

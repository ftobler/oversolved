//! What a local cut does to its view: the projections it asks for, the depth it
//! follows, the line at its border, and what its tool asks while pointing.

use std::path::Path;

use serde_json::{json, Value};

use crate::doc::local_cut::{BorderCurve, CutBoundary};
use crate::doc::DrawingDoc;
use crate::last_good::LastGood;
use crate::layout::{plan_views, Placement};
use crate::local_cut::{
    border_dragged, border_grab, border_picture, boundary_on_sheet, depth_anchor, BorderGrab,
    NoDepth,
};
use crate::projection::{decode, Curve2d, EdgeGeom, Projection, Segment};
use crate::render::{
    projection_requests_recalling, Deriver, PickTarget, ProjectionRequest, ProjectionStore,
};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};
use crate::style;

const GENERATION: &str = "g1";

fn fixture(stem: &str) -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/{stem}.dvp"));
    decode(&std::fs::read(path).expect("the fixture reads")).expect("the fixture decodes")
}

/// The rim of the hole on the front of the plate, and how deep it lies.
fn rim(projection: &Projection) -> (String, f64) {
    projection
        .edges
        .iter()
        .find_map(|edge| match &edge.geom {
            EdgeGeom::Circle { center, .. } => {
                Some((projection.edge_query(edge)?.to_string(), center[2]))
            }
            _ => None,
        })
        .expect("a hole")
}

fn square() -> Value {
    json!({"rect": [[5.0, 5.0], [30.0, 25.0]]})
}

fn cut(id: &str, view: &str, depth: Value, extra: Value) -> Value {
    let mut feature = json!({
        "kind": "local_cut", "id": id,
        "local_cut": {"view": view, "boundary": square(), "depth": depth}
    });
    for (key, value) in extra.as_object().expect("the extra fields are an object") {
        feature[key] = value.clone();
    }
    feature
}

fn through(query: &str) -> Value {
    json!({"type": "through", "anchor": {"ref": query, "role": "center"}})
}

fn drawing(cuts: Vec<Value>) -> DrawingDoc {
    let mut features = vec![
        super::sheet_feature("s1"),
        super::base_view_feature("v1", "@s1"),
    ];
    features.extend(cuts);
    serde_json::from_value(super::document(features)).expect("the drawing parses")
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

fn ask(
    doc: &DrawingDoc,
    store: &ProjectionStore,
    resolutions: &ResolutionStore,
) -> Vec<ProjectionRequest> {
    projection_requests_recalling(doc, store, resolutions, &LastGood::default())
}

/// Answer every open request with `projection`, as the host does.
fn answer(store: &mut ProjectionStore, requests: &[ProjectionRequest], projection: &Projection) {
    store.note_requests(requests);
    for request in requests {
        store.insert_decoded(&request.view, &request.key, GENERATION, projection.clone());
    }
}

fn status_of<'a>(deriver: &'a Deriver, id: &str) -> (&'a str, Option<&'a str>) {
    let row = deriver
        .model()
        .statuses
        .iter()
        .find(|row| row.id == id)
        .expect("a status row");
    (row.status, row.message.as_deref())
}

#[test]
fn a_fixed_depth_cuts_at_once_and_asks_for_the_uncut_view_to_be_placed_by() {
    let store = ProjectionStore::default();
    let none = ResolutionStore::default();
    let extra = json!({});
    let doc = drawing(vec![cut(
        "c1",
        "@v1",
        json!({"type": "at", "depth": 4.0}),
        extra,
    )]);
    let requests = ask(&doc, &store, &none);
    assert_eq!(requests.len(), 2);
    assert!(requests[1].measure_only && requests[1].cuts.is_empty());
    assert_eq!(
        serde_json::to_value(&requests[0].cuts).unwrap(),
        json!([{
            "depth_origin": [0.0, 0.0, 4.0], "normal": [0.0, 0.0, 1.0],
            "boundary": [
                [[5.0, 5.0], [30.0, 5.0]], [[30.0, 5.0], [30.0, 25.0]],
                [[30.0, 25.0], [5.0, 25.0]], [[5.0, 25.0], [5.0, 5.0]]
            ]
        }])
    );
    let plain = ask(&drawing(Vec::new()), &store, &none);
    assert_ne!(requests[0].key, plain[0].key, "the cut is part of the key");
    assert!(serde_json::to_value(&plain[0])
        .unwrap()
        .get("cuts")
        .is_none());

    let hidden = drawing(vec![cut(
        "c1",
        "@v1",
        json!({"type": "at", "depth": 4.0}),
        json!({"visible": false}),
    )]);
    assert_eq!(ask(&hidden, &store, &none)[0].key, plain[0].key);
}

#[test]
fn a_depth_that_follows_is_read_from_the_view_without_its_cut() {
    let projection = fixture("box-hole-front");
    let (query, depth) = rim(&projection);
    let doc = drawing(vec![cut("c1", "@v1", through(&query), json!({}))]);
    let resolutions = answers(&query, ResolutionStatus::Resolved);
    let mut store = ProjectionStore::default();

    // Nothing to read the depth from: the uncut view comes first.
    let first = ask(&doc, &store, &resolutions);
    assert_eq!(first.len(), 1);
    assert!(first[0].cuts.is_empty() && !first[0].measure_only);
    assert_eq!(first[0].anchors.len(), 1, "the host resolves the depth");
    answer(&mut store, &first, &projection);

    let second = ask(&doc, &store, &resolutions);
    assert_eq!(second.len(), 2);
    assert_eq!(second[0].cuts[0].depth_origin, [0.0, 0.0, depth]);
    assert_eq!(second[1].key, first[0].key);
    assert!(second[1].measure_only);
    answer(&mut store, &second, &projection);
    let settled = ask(&doc, &store, &resolutions);
    assert_eq!(settled, second, "the cut picture asks for nothing new");

    // The hole moves away from the viewer: one new cut, then rest again.
    let mut moved = projection.clone();
    for edge in &mut moved.edges {
        if let EdgeGeom::Circle { center, .. } = &mut edge.geom {
            center[2] -= 3.0;
        }
    }
    let mut store = ProjectionStore::default();
    answer(&mut store, &second, &moved);
    let third = ask(&doc, &store, &resolutions);
    assert_eq!(third[0].cuts[0].depth_origin, [0.0, 0.0, depth - 3.0]);
    assert_eq!(third[1].key, second[1].key);
    answer(&mut store, &third, &moved);
    assert_eq!(ask(&doc, &store, &resolutions), third);
}

#[test]
fn the_uncut_view_is_never_what_the_view_falls_back_to() {
    let projection = fixture("box-hole-front");
    let (query, _) = rim(&projection);
    let doc = drawing(vec![cut("c1", "@v1", through(&query), json!({}))]);
    let resolutions = answers(&query, ResolutionStatus::Resolved);
    let mut store = ProjectionStore::default();
    let first = ask(&doc, &store, &resolutions);
    answer(&mut store, &first, &projection);
    let second = ask(&doc, &store, &resolutions);
    store.note_requests(&second);
    let bytes = std::fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/box-hole-front.dvp"),
    )
    .expect("the fixture reads");
    // The host stores the cut view first and the uncut one after it.
    for request in &second {
        store
            .insert(&request.key, GENERATION, &bytes)
            .expect("stored");
    }
    let shown = store
        .for_view("v1", "a key not stored yet")
        .expect("a slot");
    assert_eq!(shown.key, second[0].key);
}

#[test]
fn an_equal_uncut_view_serves_the_depth() {
    let projection = fixture("box-hole-front");
    let (query, _) = rim(&projection);
    let doc = drawing(vec![
        super::base_view_feature("v2", "@s1"),
        cut("c1", "@v2", through(&query), json!({})),
    ]);
    let resolutions = answers(&query, ResolutionStatus::Resolved);
    let mut store = ProjectionStore::default();
    let first = ask(&doc, &store, &resolutions);
    answer(&mut store, &first, &projection);
    let second = ask(&doc, &store, &resolutions);
    assert!(second.iter().all(|request| !request.measure_only));
    assert_eq!(second[1].cuts.len(), 1);
}

#[test]
fn a_lost_depth_keeps_cutting_where_it_was_and_turns_the_row_red() {
    let projection = fixture("box-hole-front");
    let (query, depth) = rim(&projection);
    let mut doc = drawing(vec![cut("c1", "@v1", through(&query), json!({}))]);
    let good = answers(&query, ResolutionStatus::Resolved);
    let mut store = ProjectionStore::default();
    let first = ask(&doc, &store, &good);
    answer(&mut store, &first, &projection);
    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut store, &good);
    assert_eq!(status_of(&deriver, "c1"), ("ok", None));

    let lost = answers(&query, ResolutionStatus::Unresolved);
    deriver.update(&doc, &mut store, &lost);
    let red = (
        "error",
        Some("Local cut lost what sets its depth. Click a new depth."),
    );
    assert_eq!(status_of(&deriver, "c1"), red);
    let requests = projection_requests_recalling(&doc, &store, &lost, deriver.last_good());
    assert_eq!(requests[0].cuts[0].depth_origin, [0.0, 0.0, depth]);

    // The saved file knows the depth, and a reopened drawing cuts there at once.
    let saved = deriver.last_good().merged(&doc);
    let text = serde_json::to_value(&saved).unwrap();
    assert_eq!(text["features"][2]["local_cut"]["last"], json!(depth));
    doc = saved;
    let reopened = LastGood::take_from(&mut doc);
    let empty = ProjectionStore::default();
    let requests = projection_requests_recalling(&doc, &empty, &lost, &reopened);
    assert_eq!(requests[0].cuts[0].depth_origin, [0.0, 0.0, depth]);
    assert!(requests[1].measure_only);
}

/// A cut that takes the right side of the plate away leaves the picture with
/// another middle. The view, its child and a note must not follow that.
#[test]
fn a_cut_that_changes_the_silhouette_moves_nothing() {
    let whole = fixture("box-hole-front");
    let mut opened = whole.clone();
    opened.segments.retain(|segment| match &segment.curve {
        Curve2d::Line { p0, p1 } => p0[0].max(p1[0]) < 39.0,
        _ => true,
    });
    let doc = |cuts: Vec<Value>| -> DrawingDoc {
        let mut features = vec![
            super::sheet_feature("s1"),
            super::base_view_feature("v1", "@s1"),
            super::projected_feature("v2", "@v1", "above", 70.0),
            super::note_feature("n1", json!({"view": "@v1"})),
        ];
        features.extend(cuts);
        serde_json::from_value(super::document(features)).expect("the drawing parses")
    };
    let none = ResolutionStore::default();
    let picture = |doc: &DrawingDoc| {
        let mut store = ProjectionStore::default();
        let requests = ask(doc, &store, &none);
        store.note_requests(&requests);
        for request in &requests {
            let shows = if request.cuts.is_empty() {
                &whole
            } else {
                &opened
            };
            store.insert_decoded(&request.view, &request.key, GENERATION, shows.clone());
        }
        let mut deriver = Deriver::new();
        deriver.update(doc, &mut store, &none);
        let places: Vec<Placement> = deriver
            .model()
            .views
            .iter()
            .map(|view| view.placement.clone())
            .collect();
        (places, deriver.model().views[0].notes.primitives.clone())
    };
    let before = picture(&doc(Vec::new()));
    let depth = json!({"type": "at", "depth": 0.0});
    let after = picture(&doc(vec![cut("c1", "@v1", depth, json!({}))]));
    assert_eq!(before.0.len(), 2);
    assert_eq!(after, before);
}

/// The front view with one break line through the middle of the plate.
fn broken() -> Projection {
    let mut projection = fixture("box-hole-front");
    projection.segments.push(Segment {
        class: 0x21,
        source_kind: 2,
        source: 0,
        curve: Curve2d::Line {
            p0: [3.0, 3.0],
            p1: [3.0, 27.0],
        },
    });
    projection
}

fn derived(doc: &DrawingDoc, projection: &Projection) -> Deriver {
    let mut store = ProjectionStore::default();
    let none = ResolutionStore::default();
    let requests = ask(doc, &store, &none);
    answer(&mut store, &requests, projection);
    let mut deriver = Deriver::new();
    deriver.update(doc, &mut store, &none);
    deriver
}

#[test]
fn a_break_line_is_thin_and_cannot_be_picked() {
    let doc = drawing(Vec::new());
    let deriver = derived(&doc, &broken());
    let view = &deriver.model().views[0];
    let line = view.geometry.primitives.last().expect("a line");
    assert_eq!(line.style().id, style::THIN);
    assert_eq!(line.style().pick, None);
    assert_eq!(
        derived(&doc, &fixture("box-hole-front"))
            .model()
            .picks
            .len(),
        deriver.model().picks.len()
    );
}

#[test]
fn a_break_line_reaches_every_export() {
    let doc = drawing(Vec::new());
    let counts = |projection: &Projection| {
        let deriver = derived(&doc, projection);
        let svg = deriver.export_sheet("s1").expect("the SVG exports");
        let pdf = deriver.export_pdf("CUT").expect("the PDF exports").bytes;
        let pdf = String::from_utf8(pdf).expect("the PDF is ASCII");
        let dxf = deriver.export_dxf("s1", None).expect("the DXF exports");
        let dxf = String::from_utf8(dxf).expect("the DXF is UTF-8");
        [
            svg.matches("stroke-width=\"0.25\"").count(),
            pdf.lines().filter(|line| *line == "S").count(),
            dxf.matches("AcDbEntity\n8\nTHIN\n").count(),
        ]
    };
    let (with, without) = (counts(&broken()), counts(&fixture("box-hole-front")));
    assert_eq!([0, 1, 2].map(|i| with[i] - without[i]), [1, 1, 1]);
}

#[test]
fn a_scale_change_leaves_the_border_on_the_part() {
    let projection = fixture("box-hole-front");
    let at_scale = |scale: Value| {
        let mut view = super::base_view_feature("v1", "@s1");
        view["base_view"]["scale"] = scale;
        let doc: DrawingDoc = serde_json::from_value(super::document(vec![
            super::sheet_feature("s1"),
            view,
            cut("c1", "@v1", json!({"type": "at", "depth": 0.0}), json!({})),
        ]))
        .expect("the drawing parses");
        let request = ask(
            &doc,
            &ProjectionStore::default(),
            &ResolutionStore::default(),
        )
        .remove(0);
        let map = [("v1".to_string(), &projection)].into_iter().collect();
        (request, plan_views(&doc, &map).remove(0))
    };
    let (one, small) = at_scale(json!([1, 1]));
    let (two, large) = at_scale(json!([2, 1]));
    assert_eq!(one.key, two.key, "a scale is no new cut");
    let boundary: CutBoundary = serde_json::from_value(square()).unwrap();
    for placement in [&small, &large] {
        let sheet = boundary_on_sheet(&boundary, placement);
        // The corner stays 5 beside and 5 above the plate's own corner.
        let origin = placement.model_to_sheet([0.0, 0.0]);
        let CutBoundary::Rect([corner, _]) = &sheet else {
            panic!("a rectangle stays one");
        };
        let off = 5.0 * placement.scale;
        assert!((corner[0] - origin[0] - off).abs() < 1e-9);
        assert!((corner[1] - origin[1] - off).abs() < 1e-9);
        let back = border_picture(sheet, placement, 297.0).boundary;
        let CutBoundary::Rect([a, b]) = back else {
            panic!("a rectangle stays one");
        };
        for (got, want) in [a[0], a[1], b[0], b[1]].iter().zip([5.0, 5.0, 30.0, 25.0]) {
            assert!((got - want).abs() < 1e-9);
        }
    }
}

#[test]
fn hidden_lines_are_shown_on_request_without_a_new_projection() {
    let mut doc = drawing(Vec::new());
    if let Some(crate::DrawingFeature::BaseView { base_view, .. }) = doc.feature_mut("v1") {
        base_view.hidden_lines = Some(false);
    }
    // The hole's far rim lies exactly behind the near one here, so move it.
    let mut projection = fixture("box-hole-front");
    for segment in &mut projection.segments {
        if segment.class & 1 == 0 {
            if let Curve2d::Arc { center, .. } = &mut segment.curve {
                center[0] += 6.0;
            }
        }
    }
    let none = ResolutionStore::default();
    let mut store = ProjectionStore::default();
    let requests = ask(&doc, &store, &none);
    answer(&mut store, &requests, &projection);
    let mut deriver = Deriver::new();
    let mut hidden = |view: Option<&str>| {
        deriver.reveal_hidden(view.map(str::to_string));
        deriver.update(&doc, &mut store, &none);
        deriver.model().views[0]
            .geometry
            .primitives
            .iter()
            .filter(|primitive| primitive.style().id == style::HIDDEN)
            .count()
    };
    assert_eq!(hidden(None), 0);
    assert_ne!(hidden(Some("v1")), 0);
    assert_eq!(hidden(Some("v2")), 0, "another view keeps its own lines");
    assert_eq!(hidden(None), 0);
    assert_eq!(ask(&doc, &store, &none), requests);
}

// ─── The tool ───

fn placed(orientation: &str, projection: &Projection) -> Placement {
    let mut view = super::base_view_feature("v1", "@s1");
    view["base_view"]["orientation"] = json!({"named": orientation});
    let doc: DrawingDoc =
        serde_json::from_value(super::document(vec![super::sheet_feature("s1"), view]))
            .expect("the drawing parses");
    let map = [("v1".to_string(), projection)].into_iter().collect();
    plan_views(&doc, &map).remove(0)
}

fn edge_target(query: &str) -> PickTarget {
    PickTarget::Edge {
        view: "v1".to_string(),
        minted: query.to_string(),
        instance: None,
    }
}

#[test]
fn a_click_on_a_round_cuts_to_its_middle() {
    let projection = fixture("box-hole-right");
    let placement = placed("right", &projection);
    let (query, _) = rim(&projection);
    let anchor = depth_anchor(&edge_target(&query), &placement, &projection, [0.0, 0.0])
        .expect("the rim has a middle");
    assert_eq!(serde_json::to_value(anchor.role).unwrap(), json!("center"));

    let bore = projection
        .faces
        .iter()
        .find(|face| matches!(face.facts, crate::projection::SurfaceFacts::Cylinder { .. }))
        .expect("the hole's wall");
    let wall = |view: &str| PickTarget::Outline {
        view: view.to_string(),
        face: projection.face_query(bore).expect("named").to_string(),
        index: 0,
        bbox: crate::layout::Bbox {
            min: [0.0, 0.0],
            max: [1.0, 1.0],
        },
        extreme: None,
        instance: None,
    };
    let anchor =
        depth_anchor(&wall("v1"), &placement, &projection, [0.0, 0.0]).expect("across the view");
    assert_eq!(serde_json::to_value(anchor.role).unwrap(), json!("axis"));
    // Looked at along its axis the same wall has no middle.
    let front = placed("front", &fixture("box-hole-front"));
    assert_eq!(
        depth_anchor(&wall("v1"), &front, &projection, [0.0, 0.0]),
        Err(NoDepth::Varies)
    );
}

#[test]
fn a_click_on_an_edge_that_runs_away_takes_the_nearest_named_point() {
    let mut projection = fixture("box-front");
    let placement = placed("front", &projection);
    let index = projection
        .edges
        .iter()
        .position(|edge| matches!(&edge.geom, EdgeGeom::Line { start, end } if start[0] != end[0]))
        .expect("a level edge");
    let query = projection
        .edge_query(&projection.edges[index])
        .unwrap()
        .to_string();
    let level = depth_anchor(&edge_target(&query), &placement, &projection, [0.0, 0.0]).unwrap();
    assert_eq!(serde_json::to_value(level.role).unwrap(), json!("whole"));

    let EdgeGeom::Line { start, end } = &mut projection.edges[index].geom else {
        unreachable!("found as a line");
    };
    end[2] -= 7.0;
    let (start, end) = (*start, *end);
    let role_at = |point: [f64; 3]| {
        let click = placement.model_to_sheet([point[0], point[1]]);
        let anchor = depth_anchor(&edge_target(&query), &placement, &projection, click).unwrap();
        serde_json::to_value(anchor.role).unwrap()
    };
    assert_eq!(role_at(start), json!("start"));
    assert_eq!(role_at(end), json!("end"));
}

#[test]
fn a_border_is_reshaped_by_its_points_and_its_line() {
    let points = vec![[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]];
    let loop_ = CutBoundary::Points(points.clone());
    assert_eq!(
        border_grab(&loop_, [20.5, 0.4], 1.0),
        Some(BorderGrab::Point(1))
    );
    assert_eq!(border_grab(&loop_, [10.0, 10.0], 1.0), None);
    let BorderCurve::Bezier(poles) = loop_.curves().unwrap()[1].clone() else {
        panic!("a loop of points is smooth");
    };
    let on_line = geom_core::fit_spline::bezier_eval(&poles, 0.5);
    let held = border_grab(&loop_, on_line, 1.0).expect("the line is held");
    assert_eq!(held, BorderGrab::Side(1));
    let CutBoundary::Points(moved) = border_dragged(&loop_, held, [26.0, 10.0]) else {
        panic!("a loop stays one");
    };
    assert_eq!(
        moved,
        [points[0], points[1], [26.0, 10.0], points[2], points[3]]
    );

    let rect = CutBoundary::Rect([[0.0, 0.0], [20.0, 10.0]]);
    let dragged = |at: [f64; 2], to: [f64; 2]| {
        border_dragged(&rect, border_grab(&rect, at, 1.0).expect("held"), to)
    };
    assert_eq!(
        dragged([20.0, 0.0], [25.0, -3.0]),
        CutBoundary::Rect([[0.0, -3.0], [25.0, 10.0]])
    );
    assert_eq!(
        dragged([20.0, 5.0], [30.0, 7.0]),
        CutBoundary::Rect([[0.0, 0.0], [30.0, 10.0]])
    );
}

#[test]
fn a_border_that_crosses_itself_is_drawn_and_says_why() {
    let projection = fixture("box-hole-front");
    let placement = placed("front", &projection);
    let picture =
        |points: Vec<[f64; 2]>| border_picture(CutBoundary::Points(points), &placement, 297.0);
    let good = picture(vec![[80.0, 90.0], [110.0, 90.0], [110.0, 110.0]]);
    assert_eq!(good.problem, None);
    assert!(good.svg.contains("<polygon"), "{}", good.svg);
    let eight = picture(vec![
        [80.0, 90.0],
        [110.0, 110.0],
        [110.0, 90.0],
        [80.0, 110.0],
    ]);
    assert_eq!(eight.problem.as_deref(), Some("The border crosses itself."));
    // It is still drawn, so the user sees where it crosses.
    assert!(eight.svg.contains("<polygon"));
    let begun = picture(vec![[80.0, 90.0], [110.0, 90.0]]);
    assert!(begun.svg.contains("<polyline"), "{}", begun.svg);
}

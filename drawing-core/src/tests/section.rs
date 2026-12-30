//! Section and detail document behaviour: frames, placement, letters.

use serde_json::json;

use crate::doc::features::{DrawingFeature, NamedView, ProjectionAngle, Side};
use crate::frames::ViewFrame;
use crate::layout::{plan_views, synthetic_projection};

use super::{exec_ok, refusal, session};

const PART: &str = "part-demo";

fn add_base(session: &mut super::DrawingSession) {
    exec_ok(
        session,
        json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": PART, "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
}

fn add_section(session: &mut super::DrawingSession, id: &str, from: &str) {
    exec_ok(
        session,
        json!({
            "type": "add_section_view", "id": id, "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 0},
            "from": from, "offset": 60
        }),
    );
}

#[test]
fn a_section_line_through_a_ranked_anchor_without_an_extreme_is_refused() {
    let mut session = session();
    add_base(&mut session);
    assert_eq!(
        refusal(
            &mut session,
            json!({
                "type": "add_section_view", "id": "v2", "parent": "@v1",
                "line": {
                    "type": "through", "orientation": "vertical",
                    "anchor": {"ref": "q1", "role": {"section_edge": {"rank": 1}}}
                },
                "from": "right", "offset": 60
            }),
        ),
        "a section edge's rank needs the extreme it is counted from"
    );
}

#[test]
fn a_vertical_section_line_from_the_right_uses_the_projected_frame() {
    let mut session = session();
    add_base(&mut session);
    add_section(&mut session, "v2", "right");
    let doc = session.doc();
    let projections = [("v1".to_string(), synthetic_projection(1.0, Vec::new()))];
    let map: std::collections::HashMap<String, &crate::projection::Projection> = projections
        .iter()
        .map(|(id, projection)| (id.clone(), projection))
        .collect();
    let plan = plan_views(doc, &map);
    let section = plan
        .iter()
        .find(|view| view.id == "v2")
        .expect("the section");
    let parent = plan
        .iter()
        .find(|view| view.id == "v1")
        .expect("the parent");
    assert_eq!(
        section.frame,
        ViewFrame::projected(parent.frame, Side::Right.into())
    );
    // First angle puts the right-side view left of its parent; the frame is
    // unchanged when the angle flips, only the sheet side moves.
    assert!(section.at[0] < parent.at[0]);
    let frame = section.frame;
    let mut flipped = doc.clone();
    flipped.projection = Some(ProjectionAngle::ThirdAngle);
    let plan = plan_views(&flipped, &map);
    let section = plan
        .iter()
        .find(|view| view.id == "v2")
        .expect("the section");
    assert_eq!(section.frame, frame, "the image does not turn");
    assert!(section.at[0] > parent.at[0], "third angle puts it right");
}

#[test]
fn a_section_keeps_the_model_origin_level_with_its_parent() {
    use crate::projection::Curve2d;
    let diagonal =
        |p0: [f64; 2], p1: [f64; 2]| synthetic_projection(1.0, vec![Curve2d::Line { p0, p1 }]);
    // The cut removes the tallest and widest part of a lopsided model.
    let parent = diagonal([-10.0, 0.0], [50.0, 80.0]);
    let cut = diagonal([-10.0, 0.0], [20.0, 30.0]);
    for angle in [ProjectionAngle::FirstAngle, ProjectionAngle::ThirdAngle] {
        for (from, orientation, shared) in [
            ("left", "vertical", 1),
            ("right", "vertical", 1),
            ("above", "horizontal", 0),
            ("below", "horizontal", 0),
        ] {
            let mut session = session();
            add_base(&mut session);
            exec_ok(
                &mut session,
                json!({
                    "type": "add_section_view", "id": "v2", "parent": "@v1",
                    "line": {"type": "at", "orientation": orientation, "position": 0},
                    "from": from, "offset": 60
                }),
            );
            let mut doc = session.doc().clone();
            doc.projection = Some(angle);
            let map = std::collections::HashMap::from([
                ("v1".to_string(), &parent),
                ("v2".to_string(), &cut),
            ]);
            let plan = plan_views(&doc, &map);
            let view = |id: &str| plan.iter().find(|view| view.id == id).expect("the view");
            let (base, section) = (view("v1"), view("v2"));
            let case = format!("{from}, {angle:?}");
            for point in [[0.0, 0.0], [7.0, 7.0]] {
                assert!(
                    (section.model_to_sheet(point)[shared] - base.model_to_sheet(point)[shared])
                        .abs()
                        < 1e-9,
                    "{case}: the same model point is level in both"
                );
            }
            assert!(
                (section.to_sheet([0.0, 0.0])[shared] - base.to_sheet([0.0, 0.0])[shared]).abs()
                    < 1e-9,
                "{case}: annotations measure from that origin too"
            );
            // `at` is still the picture's centre, which the label and the
            // selection box are placed by.
            let low = section.model_to_sheet([-10.0, 0.0]);
            let high = section.model_to_sheet([20.0, 30.0]);
            for axis in 0..2 {
                assert!(((low[axis] + high[axis]) * 0.5 - section.at[axis]).abs() < 1e-9);
            }
            let label = crate::section::view_label(&doc, section).expect("a label");
            assert!((label.centre[0] - section.at[0]).abs() < 1e-9, "{case}");
            assert!(label.centre[1] > high[1], "{case}: above the picture");
        }
    }
}

#[test]
fn a_section_without_a_picture_stays_where_the_document_puts_it() {
    use crate::projection::Curve2d;
    let mut session = session();
    add_base(&mut session);
    add_section(&mut session, "v2", "right");
    // The model lies far from its origin, so following it would show.
    let parent = synthetic_projection(
        1.0,
        vec![Curve2d::Line {
            p0: [0.0, 500.0],
            p1: [40.0, 530.0],
        }],
    );
    let empty = synthetic_projection(1.0, Vec::new());
    let both = [("v1".to_string(), &parent), ("v2".to_string(), &empty)];
    let pending_section = [("v1".to_string(), &parent)];
    let pending_parent = [("v2".to_string(), &parent)];
    for projections in [&both[..], &pending_section[..], &pending_parent[..]] {
        let map = projections.iter().cloned().collect();
        let plan = plan_views(session.doc(), &map);
        let section = plan.iter().find(|view| view.id == "v2").expect("a view");
        assert_eq!(section.at, [40.0, 100.0]);
    }
}

#[test]
fn a_section_of_a_projected_view_lines_up_with_that_view() {
    use crate::projection::Curve2d;
    let mut session = session();
    add_base(&mut session);
    exec_ok(
        &mut session,
        json!({
            "type": "add_projected_view", "id": "p1", "parent": "@v1",
            "from": "right", "offset": 60
        }),
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_section_view", "id": "v2", "parent": "@p1",
            "line": {"type": "at", "orientation": "vertical", "position": 0},
            "from": "right", "offset": 60
        }),
    );
    let diagonal =
        |p1: [f64; 2]| synthetic_projection(1.0, vec![Curve2d::Line { p0: [0.0, 0.0], p1 }]);
    let (base, parent, cut) = (
        diagonal([50.0, 120.0]),
        diagonal([30.0, 80.0]),
        diagonal([50.0, 20.0]),
    );
    let map = std::collections::HashMap::from([
        ("v1".to_string(), &base),
        ("p1".to_string(), &parent),
        ("v2".to_string(), &cut),
    ]);
    let plan = plan_views(session.doc(), &map);
    let height = |id: &str| {
        let view = plan.iter().find(|view| view.id == id).expect("a view");
        view.model_to_sheet([0.0, 0.0])[1]
    };
    assert!((height("v2") - height("p1")).abs() < 1e-9);
}

#[test]
fn the_cut_faces_count_into_a_sections_box() {
    use crate::layout::projection_bbox;
    use crate::projection::{Curve2d, Region, RegionCurve, RegionLoop};
    let line = |p0: [f64; 2], p1: [f64; 2]| Curve2d::Line { p0, p1 };
    let mut projection = synthetic_projection(1.0, vec![line([0.0, 0.0], [10.0, 10.0])]);
    projection.regions = vec![Region {
        body: 0,
        loops: vec![RegionLoop {
            outer: true,
            curves: vec![RegionCurve {
                curve: line([-5.0, 2.0], [4.0, 25.0]),
                face: Some(0),
            }],
        }],
    }];
    let bbox = projection_bbox(&projection);
    assert_eq!((bbox.min, bbox.max), ([-5.0, 0.0], [10.0, 25.0]));
}

#[test]
fn the_cut_plane_of_a_vertical_line_is_the_viewers_side() {
    let mut session = session();
    add_base(&mut session);
    add_section(&mut session, "v2", "right");
    let doc = session.doc();
    let section = doc
        .features
        .iter()
        .find_map(|feature| match feature {
            DrawingFeature::SectionView { section_view, .. } => Some(section_view),
            _ => None,
        })
        .expect("the section");
    let parent = ViewFrame::named(NamedView::Front);
    let frame = ViewFrame::projected(parent, section.from.into());
    assert_eq!(
        frame.n,
        [1.0, 0.0, 0.0],
        "the plane's normal is the viewer side"
    );
}

#[test]
fn a_mismatched_line_and_viewer_side_is_refused() {
    let mut session = session();
    add_base(&mut session);
    let message = super::refusal(
        &mut session,
        json!({
            "type": "add_section_view", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 0},
            "from": "above", "offset": 60
        }),
    );
    assert!(message.contains("vertical section line"), "{message}");
}

#[test]
fn letters_are_next_free_in_log_order_skipping_i_o_q() {
    let mut session = session();
    add_base(&mut session);
    add_section(&mut session, "v2", "right");
    add_section(&mut session, "v3", "right");
    let letter = |session: &super::DrawingSession, id: &str| {
        session.doc().view_letter(id).expect("a letter")
    };
    assert_eq!(letter(&session, "v2"), "A");
    assert_eq!(letter(&session, "v3"), "B");

    // A hand-set override is kept and reserves itself.
    exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v3",
            "field": "letter", "value": {"letter": "I"}
        }),
    );
    assert_eq!(letter(&session, "v3"), "I");
    // The next new view skips the manually used I as well as the automatic A.
    exec_ok(
        &mut session,
        json!({
            "type": "add_section_view", "id": "v4", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 5},
            "from": "right", "offset": 60
        }),
    );
    assert_eq!(letter(&session, "v4"), "B");
}

#[test]
fn a_deleted_letter_is_free_for_the_next_new_view_only() {
    let mut session = session();
    add_base(&mut session);
    add_section(&mut session, "v2", "right");
    add_section(&mut session, "v3", "right");
    exec_ok(
        &mut session,
        json!({"type": "delete_feature", "target": "@v2", "cascade": true}),
    );
    assert_eq!(
        session.doc().view_letter("v3").as_deref(),
        Some("B"),
        "the surviving view keeps its letter"
    );
    exec_ok(
        &mut session,
        json!({
            "type": "add_section_view", "id": "v4", "parent": "@v1",
            "line": {"type": "at", "orientation": "vertical", "position": 5},
            "from": "right", "offset": 60
        }),
    );
    assert_eq!(
        session.doc().view_letter("v4").as_deref(),
        Some("A"),
        "the deleted A is the next new one's"
    );
}

#[test]
fn a_detail_is_placed_freely_at_its_own_scale() {
    let mut session = session();
    add_base(&mut session);
    exec_ok(
        &mut session,
        json!({
            "type": "add_detail_view", "id": "d1", "parent": "@v1",
            "center": [10, 5], "radius": 12, "scale": [5, 1],
            "sheet": "@s1", "at": [300, 100]
        }),
    );
    let doc = session.doc();
    let map: std::collections::HashMap<String, &crate::projection::Projection> =
        std::collections::HashMap::new();
    let plan = plan_views(doc, &map);
    let detail = plan
        .iter()
        .find(|view| view.id == "d1")
        .expect("the detail");
    assert_eq!(detail.at, [300.0, 100.0]);
    assert!((detail.scale - 5.0).abs() <= 1e-12, "its own 5:1 scale");
    assert_eq!(
        detail.projection_view, "v1",
        "it draws the parent's projection"
    );
    assert_eq!(doc.view_letter("d1").as_deref(), Some("A"));
}

#[test]
fn a_section_edge_is_ambiguous_until_an_extreme_names_the_curve() {
    use crate::annotate::anchor::AnchorState;
    use crate::annotate::cut_edge::section_edge;
    use crate::doc::features::{Extreme, SectionEdgeRole};
    use crate::projection::{
        Body, Curve2d, FaceRow, Frame, Projection, Region, RegionCurve, RegionLoop, SurfaceFacts,
    };
    let projection = Projection {
        version: crate::projection::DVP_VERSION,
        unit_to_mm: 1.0,
        frame: Frame {
            origin: [0.0, 0.0, 0.0],
            dir: [0.0, 0.0, -1.0],
            x_dir: [1.0, 0.0, 0.0],
        },
        strings: vec!["body".to_string(), "wall".to_string()],
        bodies: vec![Body {
            id: 0,
            instance_path: None,
        }],
        edges: Vec::new(),
        vertices: Vec::new(),
        faces: vec![FaceRow {
            body: 0,
            query: 1,
            facts: SurfaceFacts::Flat {
                centroid: [0.0, 5.0, 0.0],
                normal: [0.0, 0.0, 1.0],
            },
        }],
        segments: Vec::new(),
        regions: vec![Region {
            body: 0,
            loops: vec![
                RegionLoop {
                    outer: true,
                    curves: vec![RegionCurve {
                        curve: Curve2d::Line {
                            p0: [0.0, 0.0],
                            p1: [10.0, 0.0],
                        },
                        face: Some(0),
                    }],
                },
                RegionLoop {
                    outer: true,
                    curves: vec![RegionCurve {
                        curve: Curve2d::Line {
                            p0: [0.0, 10.0],
                            p1: [10.0, 10.0],
                        },
                        face: Some(0),
                    }],
                },
            ],
        }],
        threads: Vec::new(),
        depth_extent: None,
        hlr_ms: 0.0,
    };
    let frame = ViewFrame::named(NamedView::Front);
    let resolve = |extreme| {
        let role = SectionEdgeRole {
            extreme,
            ..Default::default()
        };
        section_edge(&projection, frame, "wall", &role, 1.0, None)
    };
    let ambiguous = resolve(None);
    assert_eq!(ambiguous.state, AnchorState::Ambiguous);
    let picked = resolve(Some(Extreme::YMax));
    assert_eq!(picked.state, AnchorState::Resolved);
    assert!((picked.geometry.expect("a point").point[1] - 10.0).abs() <= 1e-9);
}

#[test]
fn a_detail_cannot_enlarge_another_detail() {
    let mut session = session();
    add_base(&mut session);
    exec_ok(
        &mut session,
        json!({
            "type": "add_detail_view", "id": "d1", "parent": "@v1",
            "center": [0, 0], "radius": 10, "scale": [2, 1],
            "sheet": "@s1", "at": [300, 100]
        }),
    );
    let message = super::refusal(
        &mut session,
        json!({
            "type": "add_detail_view", "parent": "@d1",
            "center": [0, 0], "radius": 10, "scale": [2, 1],
            "sheet": "@s1", "at": [100, 100]
        }),
    );
    assert!(
        message.contains("cannot enlarge another detail"),
        "{message}"
    );
}

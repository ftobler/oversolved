//! The knurl patch in side views and the note whose text follows its mark.

use export_2d::Primitive;

use crate::doc::features::{
    Anchor, AnchorRole, DrawingFeature, HlrAlgo, LeaderStyle, NamedView, NoteAttach, NoteDef,
    NoteLeader, SourceKind, SourceRef,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::projection::{
    Body, Curve2d, FaceRow, Frame, KnurlPattern, Projection, Segment, SurfaceFacts, ThreadMark,
    ThreadRow,
};
use crate::render::{Deriver, ProjectionStore};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};
use crate::style;

const SOURCE: &str = "part-demo";
const GENERATION: &str = "g1";
const FACE: &str = "?knurl";

fn placement(hidden_lines: bool) -> Placement {
    Placement {
        id: "v1".to_string(),
        projection_view: "v1".to_string(),
        sheet: "s1".to_string(),
        source: SourceRef {
            doc_id: SOURCE.to_string(),
            kind: SourceKind::Part,
        },
        frame: ViewFrame::named(NamedView::Front),
        at: [100.0, 100.0],
        scale: 1.0,
        box_centre: [0.0, 0.0],
        box_size: [10.0, 10.0],
        origin_on_sheet: [100.0, 100.0],
        options: style::LineOptions {
            hidden_lines,
            tangent_edges: crate::doc::features::TangentEdges::Hidden,
        },
        algo: HlrAlgo::Exact,
        bodies: None,
        instances: None,
    }
}

fn knurl_row(axis: [f64; 3], length: f64) -> ThreadRow {
    ThreadRow {
        face: 0,
        center: [10.0, 0.0, 0.0],
        axis,
        length,
        wall: 3.0,
        minor: 3.0,
        major: 3.0,
        external: true,
        mark: ThreadMark::Knurl {
            pattern: KnurlPattern::Diamond,
            pitch: 0.8,
            name: None,
        },
    }
}

fn projection(axis: [f64; 3], length: f64, visible: bool, pitch: f64) -> Projection {
    let mut row = knurl_row(axis, length);
    row.mark = ThreadMark::Knurl {
        pattern: KnurlPattern::Diamond,
        pitch,
        name: None,
    };
    Projection {
        version: crate::projection::DVP_VERSION,
        unit_to_mm: 1.0,
        frame: Frame {
            origin: [0.0, 0.0, 0.0],
            dir: [0.0, 0.0, -1.0],
            x_dir: [1.0, 0.0, 0.0],
        },
        strings: vec!["body".to_string(), FACE.to_string()],
        bodies: vec![Body {
            id: 0,
            instance_path: None,
        }],
        edges: Vec::new(),
        vertices: Vec::new(),
        faces: vec![FaceRow {
            body: 0,
            query: 1,
            facts: SurfaceFacts::Cylinder {
                origin: [10.0, 0.0, 0.0],
                axis,
                radius: 3.0,
            },
        }],
        segments: vec![Segment {
            class: if visible { 0x11 } else { 0x00 },
            source_kind: 1,
            source: 0,
            curve: Curve2d::Line {
                p0: [7.0, 0.0],
                p1: [7.0, length],
            },
        }],
        regions: Vec::new(),
        threads: vec![row],
        depth_extent: None,
        hlr_ms: 0.0,
    }
}

fn lines(primitive: &[Primitive]) -> Vec<([f64; 2], [f64; 2])> {
    primitive
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Line { a, b, .. } => Some((*a, *b)),
            _ => None,
        })
        .collect()
}

fn note_doc(text: Option<&str>, role: AnchorRole) -> DrawingDoc {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(DrawingFeature::BaseView {
        id: "v1".to_string(),
        label: None,
        visible: None,
        base_view: crate::doc::features::BaseViewDef {
            sheet: Ref::new("s1"),
            source: SourceRef {
                doc_id: SOURCE.to_string(),
                kind: SourceKind::Part,
            },
            orientation: crate::doc::features::ViewOrientation::Named {
                named: NamedView::Front,
            },
            scale: None,
            at: [200.0, 150.0],
            label_offset: None,
            hidden_lines: None,
            tangent_edges: None,
            algo: None,
            bodies: None,
            instances: None,
            _legacy_centre_marks: None,
        },
    });
    doc.features.push(DrawingFeature::Note {
        id: "n1".to_string(),
        label: None,
        visible: None,
        note: NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [30.0, 30.0],
            text: text.map(str::to_string),
            leader: NoteLeader {
                anchor: Some(Anchor {
                    r#ref: FACE.to_string(),
                    role,
                    instance: None,
                }),
                at: [10.0, 0.0],
            },
            leader_style: Some(LeaderStyle::None),
        },
    });
    doc
}

fn rendered_text(doc: &DrawingDoc, projection: Projection) -> String {
    let mut resolutions = ResolutionStore::default();
    resolutions.merge(
        SOURCE,
        GENERATION,
        [ResolutionRow {
            query: FACE.to_string(),
            status: ResolutionStatus::Resolved,
            minted: Some(FACE.to_string()),
            instance: None,
            message: None,
        }],
    );
    let mut store = ProjectionStore::default();
    let request = crate::render::projection_requests(doc)
        .into_iter()
        .find(|request| request.view == "v1")
        .expect("the base view requests a projection");
    store.insert_decoded("v1", &request.key, GENERATION, projection);
    let mut deriver = Deriver::new();
    deriver.update(doc, &mut store, &resolutions);
    deriver.model().views[0]
        .notes
        .primitives
        .iter()
        .find_map(|primitive| match primitive {
            Primitive::Text { text, .. } => Some(text.clone()),
            _ => None,
        })
        .expect("the note prints its text")
}

#[test]
fn a_side_view_draws_a_thin_patch_inside_the_outline_at_one_end() {
    let projection = projection([0.0, 1.0, 0.0], 8.0, true, 0.8);
    let placement = placement(true);
    let marks: Vec<Primitive> = crate::annotate::knurl::knurl_marks(&placement, &projection, None)
        .into_iter()
        .map(|(primitive, _)| primitive)
        .collect();
    assert!(!marks.is_empty(), "a visible knurl draws its patch");
    for primitive in &marks {
        assert_eq!(primitive.style().id, style::THIN);
        let style_pick = primitive.style().pick.as_deref().unwrap_or_default();
        assert_eq!(style_pick, "h:v1:?knurl:knurl");
    }
    let drawn = lines(&marks);
    assert!(!drawn.is_empty());
    // The wall projects to x 107..113; the patch occupies the first 40% of the
    // 8-long run, 3.2 long from y 100, never the whole face.
    for (a, b) in drawn {
        for point in [a, b] {
            assert!((107.0..=113.0).contains(&point[0]), "{point:?}");
            assert!((100.0..=103.2 + 1e-9).contains(&point[1]), "{point:?}");
        }
    }
}

#[test]
fn a_body_filtered_out_hides_its_knurl_curves_and_anchor() {
    let projection = projection([0.0, 1.0, 0.0], 8.0, true, 0.8);
    let allowed = placement(true);
    assert!(!crate::annotate::knurl::knurl_curves(&projection, &allowed, FACE, None).is_empty());
    assert!(crate::annotate::knurl::knurl_anchor(
        &projection,
        allowed.frame,
        FACE,
        None,
        allowed.scale,
        Some(&allowed),
    )
    .is_some());

    let mut hidden = placement(true);
    hidden.bodies = Some(vec!["other".to_string()]);
    assert!(crate::annotate::knurl::knurl_marks(&hidden, &projection, None).is_empty());
    assert!(crate::annotate::knurl::knurl_curves(&projection, &hidden, FACE, None).is_empty());
    assert!(crate::annotate::knurl::knurl_anchor(
        &projection,
        hidden.frame,
        FACE,
        None,
        hidden.scale,
        Some(&hidden),
    )
    .is_none());
}

#[test]
fn diagonal_left_and_right_patches_have_opposite_handedness() {
    // The shader's diagonal_left uses phase = ridges*theta/tau + tan30*s and
    // diagonal_right the opposite sign. On the visible front half theta rises
    // while sheet x falls along the wall, so diagonal_left slopes down-left
    // here (dx/dy = -tan30) and diagonal_right mirrors it.
    for (pattern, expected) in [
        (KnurlPattern::DiagonalLeft, -0.577350269),
        (KnurlPattern::DiagonalRight, 0.577350269),
    ] {
        let mut projection = projection([0.0, 1.0, 0.0], 8.0, true, 0.8);
        projection.threads[0].mark = ThreadMark::Knurl {
            pattern,
            pitch: 0.8,
            name: None,
        };
        let lines = crate::annotate::knurl::knurl_curves(&projection, &placement(true), FACE, None);
        assert!(!lines.is_empty());
        for curve in lines {
            let Curve2d::Line { p0, p1 } = curve else {
                panic!("a knurl patch draws straight lines");
            };
            let dx = p1[0] - p0[0];
            let dy = p1[1] - p0[1];
            assert!(dy > 0.0, "the line runs along the axis");
            assert!(
                (dx / dy - expected).abs() < 1e-6,
                "{pattern:?}: dx/dy {} vs {expected}",
                dx / dy
            );
        }
    }
}

#[test]
fn a_partial_length_shortens_the_patch_to_its_run() {
    let full = projection([0.0, 1.0, 0.0], 8.0, true, 0.8);
    let part = projection([0.0, 1.0, 0.0], 4.0, true, 0.8);
    let placement = placement(true);
    let extent = |projection: &Projection| {
        lines(
            &crate::annotate::knurl::knurl_marks(&placement, projection, None)
                .into_iter()
                .map(|(primitive, _)| primitive)
                .collect::<Vec<_>>(),
        )
        .into_iter()
        .flat_map(|(a, b)| [a[1], b[1]])
        .fold(f64::NEG_INFINITY, f64::max)
    };
    let full_top = extent(&full);
    let part_top = extent(&part);
    assert!(part_top < full_top);
    assert!(part_top <= 100.0 + 1.6 + 1e-9, "{part_top}");
}

#[test]
fn hidden_end_and_oblique_views_draw_no_knurl() {
    let placement = placement(true);
    let hidden = projection([0.0, 1.0, 0.0], 8.0, false, 0.8);
    assert!(crate::annotate::knurl::knurl_marks(&placement, &hidden, None).is_empty());
    let end = projection([0.0, 0.0, 1.0], 8.0, true, 0.8);
    assert!(crate::annotate::knurl::knurl_marks(&placement, &end, None).is_empty());
    let oblique = projection([0.0, 0.6, 0.8], 8.0, true, 0.8);
    assert!(crate::annotate::knurl::knurl_marks(&placement, &oblique, None).is_empty());
}

#[test]
fn a_note_on_a_knurl_follows_the_pitch_until_a_text_is_typed() {
    let follow = note_doc(None, AnchorRole::Knurl);
    let first = rendered_text(&follow, projection([0.0, 1.0, 0.0], 8.0, true, 0.8));
    assert_eq!(first, "DIN 82 RGE 0.8");
    let second = rendered_text(&follow, projection([0.0, 1.0, 0.0], 8.0, true, 1.25));
    assert_eq!(second, "DIN 82 RGE 1.25");

    let typed = note_doc(Some("MY KNURL"), AnchorRole::Knurl);
    assert_eq!(
        rendered_text(&typed, projection([0.0, 1.0, 0.0], 8.0, true, 0.8)),
        "MY KNURL"
    );
    assert_eq!(
        rendered_text(&typed, projection([0.0, 1.0, 0.0], 8.0, true, 1.25)),
        "MY KNURL"
    );
    // A thread note follows the same rule.
    let mut thread = projection([0.0, 1.0, 0.0], 8.0, true, 0.8);
    thread.threads[0].mark = ThreadMark::Thread {
        nominal: 8.0,
        pitch: 1.25,
        name: None,
    };
    let thread_note = note_doc(
        None,
        AnchorRole::Thread {
            part: crate::doc::features::ThreadPart::Major,
        },
    );
    assert_eq!(rendered_text(&thread_note, thread), "M8x1.25");
}

#[test]
fn a_mark_note_stores_no_text_and_a_free_note_still_needs_one() {
    let mut session = super::session();
    super::exec_ok(
        &mut session,
        serde_json::json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": SOURCE, "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        }),
    );
    super::exec_ok(
        &mut session,
        serde_json::json!({
            "type": "add_note", "id": "n1", "attach": {"view": "@v1"},
            "at": [10, 10],
            "leader": {"anchor": {"ref": FACE, "role": "knurl"}, "at": [2, 3]}
        }),
    );
    assert!(super::doc_value(&session)["features"][2]["note"]
        .get("text")
        .is_none());
    assert_eq!(
        super::refusal(
            &mut session,
            serde_json::json!({
                "type": "add_note", "id": "n2", "attach": {"view": "@v1"},
                "at": [10, 10], "leader": {"at": [2, 3]}
            }),
        ),
        "a note needs text"
    );
    super::exec_ok(
        &mut session,
        serde_json::json!({
            "type": "set_note_field", "target": "@n1", "field": "text", "value": "TYPED"
        }),
    );
    assert_eq!(
        super::doc_value(&session)["features"][2]["note"]["text"],
        "TYPED"
    );
    super::exec_ok(
        &mut session,
        serde_json::json!({
            "type": "set_note_field", "target": "@n1", "field": "text", "value": null
        }),
    );
    assert!(super::doc_value(&session)["features"][2]["note"]
        .get("text")
        .is_none());
}

#[test]
fn a_click_on_a_knurl_patch_anchors_to_the_face_at_the_line() {
    let projection = projection([0.0, 1.0, 0.0], 8.0, true, 0.8);
    let placement = placement(true);
    let pick = crate::render::PickTarget::Knurl {
        view: "v1".to_string(),
        face: FACE.to_string(),
        instance: None,
    };
    let marks = crate::annotate::knurl::knurl_marks(&placement, &projection, None);
    let (primitive, _) = marks.first().expect("the patch draws");
    let Primitive::Line { a, b, .. } = primitive else {
        panic!("the patch draws lines");
    };
    let click = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let hit = crate::annotate::leader_anchor_at(&pick, &placement, &projection, click)
        .expect("the knurl takes a leader");
    assert_eq!(hit.anchor.role, AnchorRole::Knurl);
    assert_eq!(hit.anchor.r#ref, FACE);
    assert!((hit.tip[0] - click[0]).abs() < 1e-6);
    assert!((hit.tip[1] - click[1]).abs() < 1e-6);
}

//! Note leader rendering over the DVP fixtures: tip snapping, the landing
//! against either text edge, arrow versus dot, the lost-target status and the
//! standard arrowhead.

use std::collections::HashMap;
use std::path::Path;

use export_2d::{text, Primitive};

use crate::doc::features::{
    Anchor, AnchorRole, BaseViewDef, DrawingFeature, NamedView, NoteAttach, NoteDef, NoteLeader,
    SourceKind, SourceRef, Standard, ViewOrientation,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::layout::{plan_views, Placement};
use crate::projection::{
    decode, Body, Curve2d, EdgeGeom, FaceRow, Frame, Projection, Region, RegionCurve, RegionLoop,
    SurfaceFacts,
};
use crate::render::{Deriver, ProjectionStore};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};
use crate::style;

const SOURCE: &str = "part-demo";
const GENERATION: &str = "g1";

fn fixture(name: &str) -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(format!("{name}.dvp"));
    let bytes =
        std::fs::read(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    decode(&bytes).unwrap_or_else(|error| panic!("{name}: {error}"))
}

fn base_doc(standard: Standard, note: NoteDef) -> DrawingDoc {
    let mut doc = DrawingDoc::new_default(standard);
    doc.features.push(DrawingFeature::BaseView {
        id: "v1".to_string(),
        label: None,
        visible: None,
        base_view: BaseViewDef {
            sheet: Ref::new("s1"),
            source: SourceRef {
                doc_id: SOURCE.to_string(),
                kind: SourceKind::Part,
            },
            orientation: ViewOrientation::Named {
                named: NamedView::Front,
            },
            scale: None,
            at: [200.0, 150.0],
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
        note,
    });
    doc
}

fn note_mut(doc: &mut DrawingDoc) -> &mut NoteDef {
    doc.features
        .iter_mut()
        .find_map(|feature| match feature {
            DrawingFeature::Note { note, .. } => Some(note),
            _ => None,
        })
        .expect("the note feature")
}

fn placement_of(doc: &DrawingDoc, projection: &Projection) -> Placement {
    let mut map: HashMap<String, &Projection> = HashMap::new();
    map.insert("v1".to_string(), projection);
    plan_views(doc, &map)
        .into_iter()
        .find(|placement| placement.id == "v1")
        .expect("the base view is placed")
}

fn rendered(doc: &DrawingDoc, projection: Projection, resolutions: ResolutionStore) -> Deriver {
    let mut store = ProjectionStore::default();
    let request = crate::render::projection_requests(doc)
        .into_iter()
        .find(|request| request.view == "v1")
        .expect("the base view requests a projection");
    store.insert_decoded("v1", &request.key, GENERATION, projection);
    let mut deriver = Deriver::new();
    deriver.update(doc, &mut store, &resolutions);
    deriver
}

fn resolved(store: &mut ResolutionStore, query: &str) {
    store.merge(
        SOURCE,
        GENERATION,
        [ResolutionRow {
            query: query.to_string(),
            status: ResolutionStatus::Resolved,
            minted: Some(query.to_string()),
            instance: None,
            message: None,
        }],
    );
}

fn project(frame: ViewFrame, point: [f64; 3]) -> [f64; 2] {
    [
        point[0] * frame.x[0] + point[1] * frame.x[1] + point[2] * frame.x[2],
        point[0] * frame.y[0] + point[1] * frame.y[1] + point[2] * frame.y[2],
    ]
}

fn edge_line(projection: &Projection, placement: &Placement) -> (String, [f64; 2], [f64; 2]) {
    for edge in &projection.edges {
        let EdgeGeom::Line { start, end } = &edge.geom else {
            continue;
        };
        let a = placement.model_to_sheet(project(placement.frame, *start));
        let b = placement.model_to_sheet(project(placement.frame, *end));
        if ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt() <= 1.0 {
            continue;
        }
        return (
            projection
                .edge_query(edge)
                .expect("a minted query")
                .to_string(),
            a,
            b,
        );
    }
    panic!("the fixture has no projected line edge");
}

fn local(placement: &Placement, sheet: [f64; 2]) -> [f64; 2] {
    [
        sheet[0] - placement.origin_on_sheet[0],
        sheet[1] - placement.origin_on_sheet[1],
    ]
}

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt()
}

struct LeaderFixture {
    deriver: Deriver,
    tip: [f64; 2],
    landing_outer: [f64; 2],
    landing_inner: [f64; 2],
    text_at: [f64; 2],
}

fn edge_leader(standard: Standard, text_side: f64) -> LeaderFixture {
    let projection = fixture("box-front");
    let anchor_role = AnchorRole::Whole;
    let mut doc = base_doc(
        standard,
        NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [0.0, 0.0],
            text: "NOTE".to_string(),
            height: None,
            leader: None,
        },
    );
    let placement = placement_of(&doc, &projection);
    let (query, a, b) = edge_line(&projection, &placement);
    let hint_sheet = [a[0] + (b[0] - a[0]) * 0.25, a[1] + (b[1] - a[1]) * 0.25];
    let text_sheet = [hint_sheet[0] + text_side * 25.0, hint_sheet[1] + 18.0];
    let hint = local(&placement, hint_sheet);
    let note_at = local(&placement, text_sheet);
    let note = note_mut(&mut doc);
    note.at = note_at;
    note.leader = Some(NoteLeader {
        anchor: Anchor {
            r#ref: query.clone(),
            role: anchor_role,
            instance: None,
        },
        at: hint,
    });
    let height = 3.5;
    let width = text::width("NOTE", height);
    let mid_y = text_sheet[1] + height * 0.5;
    let (landing_outer, landing_inner) = if text_side > 0.0 {
        (
            [text_sheet[0] - style::NOTE_LANDING_MM, mid_y],
            [text_sheet[0], mid_y],
        )
    } else {
        (
            [text_sheet[0] + width + style::NOTE_LANDING_MM, mid_y],
            [text_sheet[0] + width, mid_y],
        )
    };
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, &query);
    let deriver = rendered(&doc, projection, resolutions);
    LeaderFixture {
        deriver,
        tip: hint_sheet,
        landing_outer,
        landing_inner,
        text_at: text_sheet,
    }
}

#[test]
fn a_note_leader_anchor_is_requested_with_its_view() {
    let doc = base_doc(
        Standard::Iso,
        NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [0.0, 0.0],
            text: "NOTE".to_string(),
            height: None,
            leader: Some(NoteLeader {
                anchor: Anchor {
                    r#ref: "q1".to_string(),
                    role: AnchorRole::Whole,
                    instance: None,
                },
                at: [1.0, 2.0],
            }),
        },
    );
    let requests = crate::render::projection_requests(&doc);
    let anchors = &requests
        .iter()
        .find(|request| request.view == "v1")
        .expect("the base view requests a projection")
        .anchors;
    assert_eq!(anchors.len(), 1);
    assert_eq!(anchors[0].query, "q1");
    assert_eq!(anchors[0].instance, None);
}

#[test]
fn an_edge_leader_draws_a_line_landing_and_arrow_tip_on_the_nearest_edge_point() {
    let fixture = edge_leader(Standard::Iso, 1.0);
    let notes = &fixture.deriver.model().views[0].notes;
    assert_eq!(notes.reports[0].status, "ok");
    assert!(notes.reports[0].message.is_none());

    let text_primitive = notes
        .primitives
        .iter()
        .find(|primitive| matches!(primitive, Primitive::Text { .. }))
        .expect("the note text");
    let Primitive::Text { at, .. } = text_primitive else {
        unreachable!();
    };
    assert!(
        distance(*at, fixture.text_at) <= 1e-9,
        "text stays put: {at:?} vs {:?}",
        fixture.text_at
    );

    let lines: Vec<([f64; 2], [f64; 2])> = notes
        .primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Line { a, b, .. } => Some((*a, *b)),
            _ => None,
        })
        .collect();
    assert_eq!(lines.len(), 2, "one leader and one landing");
    let leader = lines
        .iter()
        .find(|(a, b)| distance(*a, fixture.tip) <= 1e-6 || distance(*b, fixture.tip) <= 1e-6)
        .expect("the leader line starts at the tip");
    let far = if distance(leader.0, fixture.tip) <= 1e-6 {
        leader.1
    } else {
        leader.0
    };
    assert!(distance(far, fixture.landing_outer) <= 1e-6);
    let landing = lines
        .iter()
        .find(|(a, b)| {
            distance(*a, fixture.landing_outer) <= 1e-6
                && distance(*b, fixture.landing_inner) <= 1e-6
        })
        .expect("the horizontal landing ends at the text edge");
    assert!(
        (landing.1[1] - landing.0[1]).abs() <= 1e-9,
        "landing is horizontal"
    );
    assert!((distance(landing.0, landing.1) - style::NOTE_LANDING_MM).abs() <= 1e-9);

    let arrows: Vec<&Vec<[f64; 2]>> = notes
        .primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::LwPolyline { points, closed, .. } if *closed => Some(points),
            _ => None,
        })
        .collect();
    assert_eq!(arrows.len(), 1, "one arrowhead");
    assert_eq!(
        arrows[0][0], fixture.tip,
        "the arrow tip is the snapped tip"
    );

    for primitive in &notes.primitives {
        let style = primitive.style();
        assert_eq!(style.pick.as_deref(), Some("n:n1"));
        match primitive {
            Primitive::Text { .. } => assert_eq!(style.layer, "TEXT"),
            _ => assert_eq!(style.layer, "DIM"),
        }
    }
}

#[test]
fn text_left_of_the_tip_lands_on_its_right_edge() {
    let fixture = edge_leader(Standard::Iso, -1.0);
    let notes = &fixture.deriver.model().views[0].notes;
    let landing = notes
        .primitives
        .iter()
        .find_map(|primitive| match primitive {
            Primitive::Line { a, b, .. } => {
                if distance(*a, fixture.landing_outer) <= 1e-6
                    && distance(*b, fixture.landing_inner) <= 1e-6
                {
                    Some((*a, *b))
                } else {
                    None
                }
            }
            _ => None,
        })
        .expect("the landing attaches to the text right edge");
    assert!(landing.1[0] < landing.0[0], "text is left of the tip");
}

#[test]
fn a_section_region_target_gets_a_dot_not_an_arrow() {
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
            loops: vec![RegionLoop {
                outer: true,
                curves: vec![RegionCurve {
                    curve: Curve2d::Line {
                        p0: [0.0, 0.0],
                        p1: [10.0, 0.0],
                    },
                    face: 0,
                }],
            }],
        }],
        threads: Vec::new(),
        hlr_ms: 0.0,
    };
    let doc = base_doc(
        Standard::Iso,
        NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [5.0, -20.0],
            text: "WALL".to_string(),
            height: None,
            leader: Some(NoteLeader {
                anchor: Anchor {
                    r#ref: "wall".to_string(),
                    role: AnchorRole::SectionEdge { extreme: None },
                    instance: None,
                },
                at: [5.0, 0.0],
            }),
        },
    );
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, "wall");
    let deriver = rendered(&doc, projection, resolutions);
    let notes = &deriver.model().views[0].notes;
    assert_eq!(notes.reports[0].status, "ok");
    let dots: Vec<(&[f64; 2], f64)> = notes
        .primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Circle { centre, radius, .. } => Some((centre, *radius)),
            _ => None,
        })
        .collect();
    assert_eq!(dots.len(), 1, "one dot");
    assert!((dots[0].1 - style::NOTE_DOT_DIAMETER_MM * 0.5).abs() <= 1e-9);
    assert!(notes
        .primitives
        .iter()
        .all(|primitive| !matches!(primitive, Primitive::LwPolyline { .. })));

    let dxf = deriver
        .export_dxf("s1", None)
        .expect("the sheet exports as DXF");
    let dxf_text = String::from_utf8(dxf).expect("the DXF is UTF-8");
    assert_eq!(
        dxf_text.matches("0\nSOLID\n").count(),
        16,
        "the dot exports as a SOLID fan"
    );
    let pdf = deriver
        .export_pdf("note dot")
        .expect("the sheet exports as PDF");
    let pdf_text = String::from_utf8_lossy(&pdf.bytes);
    assert!(
        pdf_text.contains("0 0 0 rg"),
        "the dot sets the fill colour"
    );
    assert!(pdf_text.contains("\nf\n"), "the dot fills its circle path");
}

#[test]
fn an_unresolved_anchor_draws_the_text_only_and_reports_the_status() {
    let projection = fixture("box-front");
    let placement = placement_of(
        &base_doc(
            Standard::Iso,
            NoteDef {
                attach: NoteAttach::View(Ref::new("v1")),
                at: [0.0, 0.0],
                text: "NOTE".to_string(),
                height: None,
                leader: None,
            },
        ),
        &projection,
    );
    let (query, _, _) = edge_line(&projection, &placement);
    let doc = base_doc(
        Standard::Iso,
        NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [5.0, -20.0],
            text: "NOTE".to_string(),
            height: None,
            leader: Some(NoteLeader {
                anchor: Anchor {
                    r#ref: query,
                    role: AnchorRole::Whole,
                    instance: None,
                },
                at: [0.0, 0.0],
            }),
        },
    );
    let mut resolutions = ResolutionStore::default();
    resolutions.merge(
        SOURCE,
        GENERATION,
        [ResolutionRow {
            query: "missing-query".to_string(),
            status: ResolutionStatus::Unresolved,
            minted: None,
            instance: None,
            message: None,
        }],
    );
    // The note names the unresolved query directly.
    let mut doc = doc;
    if let Some(leader) = &mut note_mut(&mut doc).leader {
        leader.anchor.r#ref = "missing-query".to_string();
    }
    let deriver = rendered(&doc, projection, resolutions);
    let notes = &deriver.model().views[0].notes;
    assert_eq!(notes.primitives.len(), 1);
    assert!(matches!(&notes.primitives[0], Primitive::Text { .. }));
    assert_eq!(notes.reports[0].status, "error");
    assert_eq!(
        notes.reports[0].message.as_deref(),
        Some("Leader target lost")
    );
    let status = deriver
        .model()
        .statuses
        .iter()
        .find(|row| row.id == "n1")
        .expect("the note status row");
    assert_eq!(status.status, "error");
    assert_eq!(status.message.as_deref(), Some("Leader target lost"));
    let reports: serde_json::Value =
        serde_json::from_str(&deriver.note_json()).expect("the note rows are JSON");
    assert_eq!(reports[0]["id"], "n1");
    assert_eq!(reports[0]["status"], "error");
}

#[test]
fn the_ansi_arrowhead_differs_from_the_iso_one() {
    let iso = edge_leader(Standard::Iso, 1.0);
    let ansi = edge_leader(Standard::Ansi, 1.0);
    let width_of = |deriver: &Deriver| -> f64 {
        let notes = &deriver.model().views[0].notes;
        notes
            .primitives
            .iter()
            .find_map(|primitive| match primitive {
                Primitive::LwPolyline { points, closed, .. } if *closed => {
                    Some(distance(points[1], points[2]))
                }
                _ => None,
            })
            .expect("an arrowhead polygon")
    };
    let iso_width = width_of(&iso.deriver);
    let ansi_width = width_of(&ansi.deriver);
    assert!(iso_width > ansi_width + 0.5, "{iso_width} vs {ansi_width}");
    let iso_head = style::arrow_head(Standard::Iso);
    let ansi_head = style::arrow_head(Standard::Ansi);
    assert!((iso_width - iso_head.half_width_mm * 2.0).abs() <= 1e-9);
    assert!((ansi_width - ansi_head.half_width_mm * 2.0).abs() <= 1e-9);
}

#[test]
fn a_circle_leader_snaps_to_the_circle_nearest_the_hint() {
    let projection = fixture("box-hole-front");
    // Find the face-on hole circle edge and its minted query.
    let (edge_index, query) = projection
        .edges
        .iter()
        .enumerate()
        .find_map(|(index, edge)| match edge.geom {
            EdgeGeom::Circle { .. } => Some((
                index,
                projection.edge_query(edge).expect("minted").to_string(),
            )),
            _ => None,
        })
        .expect("a circular edge");
    let mut doc = base_doc(
        Standard::Iso,
        NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [0.0, 0.0],
            text: "HOLE".to_string(),
            height: None,
            leader: None,
        },
    );
    let placement = placement_of(&doc, &projection);
    let circle = match &projection.edges[edge_index].geom {
        EdgeGeom::Circle { center, radius, .. } => (*center, *radius),
        _ => unreachable!(),
    };
    let centre = placement.model_to_sheet(project(placement.frame, circle.0));
    let radius = circle.1 * placement.scale;
    let hint_sheet = [centre[0] + radius * 2.0, centre[1]];
    let text_sheet = [hint_sheet[0], hint_sheet[1] + 20.0];
    let note = note_mut(&mut doc);
    note.at = local(&placement, text_sheet);
    note.leader = Some(NoteLeader {
        anchor: Anchor {
            r#ref: query.clone(),
            role: AnchorRole::Whole,
            instance: None,
        },
        at: local(&placement, hint_sheet),
    });
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, &query);
    let deriver = rendered(&doc, projection, resolutions);
    let notes = &deriver.model().views[0].notes;
    let arrow = notes
        .primitives
        .iter()
        .find_map(|primitive| match primitive {
            Primitive::LwPolyline { points, closed, .. } if *closed => Some(points[0]),
            _ => None,
        })
        .expect("the arrow tip");
    let expected = [centre[0] + radius, centre[1]];
    assert!(
        distance(arrow, expected) <= 1e-6,
        "{arrow:?} vs {expected:?}"
    );
}

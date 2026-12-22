//! Note leader rendering over the DVP fixtures: tip snapping, the underline
//! the leader bends into from either side, the bare tip and the lost-target
//! status.

use std::collections::HashMap;
use std::path::Path;

use export_2d::{text, Primitive};

use crate::doc::features::{
    Anchor, AnchorRole, BaseViewDef, DrawingFeature, NamedView, NoteAttach, NoteDef, NoteLeader,
    SourceKind, SourceRef, Standard, TextDef, ViewOrientation,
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
    text_at: [f64; 2],
}

fn edge_leader(content: &str, text_side: f64) -> LeaderFixture {
    let projection = fixture("box-front");
    let anchor_role = AnchorRole::Whole;
    let mut doc = base_doc(
        Standard::Iso,
        NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [0.0, 0.0],
            text: content.to_string(),
            leader: NoteLeader {
                anchor: None,
                at: [0.0, 0.0],
            },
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
    note.leader = NoteLeader {
        anchor: Some(Anchor {
            r#ref: query.clone(),
            role: anchor_role,
            instance: None,
        }),
        at: hint,
    };
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, &query);
    let deriver = rendered(&doc, projection, resolutions);
    LeaderFixture {
        deriver,
        tip: hint_sheet,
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
            leader: NoteLeader {
                anchor: Some(Anchor {
                    r#ref: "q1".to_string(),
                    role: AnchorRole::Whole,
                    instance: None,
                }),
                at: [1.0, 2.0],
            },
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

/// The centre of a note's unpainted, draggable tip.
fn tip_of(primitives: &[Primitive], id: &str) -> [f64; 2] {
    let pick = format!("n:{id}:tip");
    primitives
        .iter()
        .find_map(|primitive| match primitive {
            Primitive::Circle { centre, style, .. } if style.pick.as_deref() == Some(&pick) => {
                Some(*centre)
            }
            _ => None,
        })
        .expect("the note has a tip")
}

type Segment = ([f64; 2], [f64; 2]);

/// The leader and the underline, the only shapes a note adds to its text.
fn leader_and_underline(deriver: &Deriver) -> (Segment, Segment) {
    let lines: Vec<Segment> = deriver.model().views[0]
        .notes
        .primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Line { a, b, style } => {
                assert_eq!(style.layer, "DIM");
                assert_eq!(style.pick.as_deref(), Some("n:n1"));
                Some((*a, *b))
            }
            Primitive::Text { .. } => None,
            // The unpainted tip, asserted on its own.
            Primitive::Circle { style, .. } if style.pick.as_deref() == Some("n:n1:tip") => None,
            other => panic!("a note draws no {other:?}"),
        })
        .collect();
    assert_eq!(lines.len(), 2, "one leader and one underline");
    (lines[0], lines[1])
}

fn assert_near(a: [f64; 2], b: [f64; 2]) {
    assert!(distance(a, b) <= 1e-6, "{a:?} vs {b:?}");
}

#[test]
fn an_edge_leader_ends_in_an_underline_under_the_whole_note() {
    let fixture = edge_leader("NOTE", 1.0);
    let notes = &fixture.deriver.model().views[0].notes;
    assert_eq!(notes.reports[0].status, "ok");
    assert!(notes.reports[0].message.is_none());
    let (leader, underline) = leader_and_underline(&fixture.deriver);
    let y = fixture.text_at[1] - style::NOTE_UNDERLINE_GAP_MM;
    let width = text::width("NOTE", style::NOTE_TEXT_HEIGHT_MM);
    assert_near(leader.0, fixture.tip);
    assert_near(leader.1, underline.0);
    assert_near(underline.0, [fixture.text_at[0], y]);
    assert_near(underline.1, [fixture.text_at[0] + width, y]);
}

#[test]
fn a_leader_from_the_right_meets_the_right_end_of_the_underline() {
    let fixture = edge_leader("NOTE", -1.0);
    let (leader, underline) = leader_and_underline(&fixture.deriver);
    assert_near(leader.0, fixture.tip);
    assert_near(leader.1, underline.1);
    assert!(underline.0[0] < underline.1[0]);
}

#[test]
fn a_multi_line_note_is_underlined_below_its_last_line_across_the_widest() {
    let content = "DEBURR\nALL OUTER EDGES\nR0.5";
    let fixture = edge_leader(content, 1.0);
    let (_, underline) = leader_and_underline(&fixture.deriver);
    let height = style::NOTE_TEXT_HEIGHT_MM;
    let last_baseline = fixture.text_at[1] - 2.0 * height * text::LINE_ADVANCE;
    assert!((underline.0[1] - (last_baseline - style::NOTE_UNDERLINE_GAP_MM)).abs() <= 1e-9);
    assert!(
        (underline.1[0] - underline.0[0] - text::width("ALL OUTER EDGES", height)).abs() <= 1e-9
    );
}

#[test]
fn a_face_leader_ends_bare_on_the_tip() {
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
            leader: NoteLeader {
                anchor: Some(Anchor {
                    r#ref: "wall".to_string(),
                    role: AnchorRole::SectionEdge { extreme: None },
                    instance: None,
                }),
                at: [5.0, 0.0],
            },
        },
    );
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, "wall");
    let deriver = rendered(&doc, projection, resolutions);
    let notes = &deriver.model().views[0].notes;
    assert_eq!(notes.reports[0].status, "ok");
    let (leader, _) = leader_and_underline(&deriver);
    let placement = &deriver.model().views[0].placement;
    assert!((leader.0[1] - placement.model_to_sheet([5.0, 0.0])[1]).abs() <= 1e-6);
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
                leader: NoteLeader {
                    anchor: None,
                    at: [0.0, 0.0],
                },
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
            leader: NoteLeader {
                anchor: Some(Anchor {
                    r#ref: query,
                    role: AnchorRole::Whole,
                    instance: None,
                }),
                at: [0.0, 0.0],
            },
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
    if let Some(anchor) = &mut note_mut(&mut doc).leader.anchor {
        anchor.r#ref = "missing-query".to_string();
    }
    let placement_tip = placement.to_sheet([0.0, 0.0]);
    let deriver = rendered(&doc, projection, resolutions);
    let notes = &deriver.model().views[0].notes;
    // The text, the grabbable tip and the view's own label, but no line that
    // claims a target.
    assert_eq!(notes.primitives.len(), 3);
    assert!(matches!(&notes.primitives[0], Primitive::Text { .. }));
    assert_eq!(tip_of(&notes.primitives, "n1"), placement_tip);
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
            leader: NoteLeader {
                anchor: None,
                at: [0.0, 0.0],
            },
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
    note.leader = NoteLeader {
        anchor: Some(Anchor {
            r#ref: query.clone(),
            role: AnchorRole::Whole,
            instance: None,
        }),
        at: local(&placement, hint_sheet),
    };
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, &query);
    let deriver = rendered(&doc, projection, resolutions);
    let (leader, _) = leader_and_underline(&deriver);
    assert_near(leader.0, [centre[0] + radius, centre[1]]);
}

fn free_leader(at: [f64; 2]) -> NoteLeader {
    NoteLeader { anchor: None, at }
}

#[test]
fn a_free_tip_is_drawn_where_it_is_stored_and_requests_nothing() {
    let mut doc = base_doc(
        Standard::Iso,
        NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [30.0, 20.0],
            text: "NOTE".to_string(),
            leader: free_leader([4.0, -3.0]),
        },
    );
    let requests = crate::render::projection_requests(&doc);
    assert!(requests.iter().all(|request| request.anchors.is_empty()));

    let deriver = rendered(&doc, fixture("box-front"), ResolutionStore::default());
    let view = &deriver.model().views[0];
    let tip = view.placement.to_sheet([4.0, -3.0]);
    let (leader, _) = leader_and_underline(&deriver);
    assert_near(leader.0, tip);
    assert_near(tip_of(&view.notes.primitives, "n1"), tip);
    assert_eq!(view.notes.reports[0].status, "ok");

    // A view-local tip follows its view.
    if let Some(DrawingFeature::BaseView { base_view, .. }) = doc.feature_mut("v1") {
        base_view.at = [base_view.at[0] + 12.0, base_view.at[1] - 7.0];
    }
    let moved = rendered(&doc, fixture("box-front"), ResolutionStore::default());
    let (leader, _) = leader_and_underline(&moved);
    assert_near(leader.0, [tip[0] + 12.0, tip[1] - 7.0]);
}

#[test]
fn a_sheet_note_draws_its_leader_and_a_text_draws_none() {
    let mut doc = base_doc(
        Standard::Iso,
        NoteDef {
            attach: NoteAttach::Sheet(Ref::new("s1")),
            at: [60.0, 50.0],
            text: "SEE SHEET 2".to_string(),
            leader: free_leader([40.0, 30.0]),
        },
    );
    doc.features.push(DrawingFeature::Text {
        id: "t1".to_string(),
        label: None,
        visible: None,
        text: TextDef {
            attach: NoteAttach::Sheet(Ref::new("s1")),
            at: [100.0, 50.0],
            text: "PLAIN".to_string(),
        },
    });
    let deriver = rendered(&doc, fixture("box-front"), ResolutionStore::default());
    let sheet = &deriver.model().sheets[0];
    let lines_of = |pick: &str| {
        sheet
            .primitives
            .iter()
            .filter_map(|primitive| match primitive {
                Primitive::Line { a, b, style } if style.pick.as_deref() == Some(pick) => {
                    Some((*a, *b))
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let lines = lines_of("n:n1");
    assert_eq!(lines.len(), 2);
    assert_near(lines[0].0, [40.0, 30.0]);
    assert_near(lines[0].1, lines[1].0);
    assert_near(tip_of(&sheet.primitives, "n1"), [40.0, 30.0]);
    assert!(lines_of("n:t1").is_empty());

    let info = |pick: &str| deriver.model().pick_info(pick).expect("the pick is known");
    assert_eq!(info("n:n1")["kind"], "note");
    assert_eq!(info("n:n1:tip")["kind"], "note_tip");
    assert_eq!(info("n:n1:tip")["feature"], "n1");
    assert_eq!(info("n:t1")["kind"], "text");
    let svg = deriver.export_sheet("s1").expect("exports");
    assert!(!svg.contains(":tip"), "no export draws the tip handle");
}

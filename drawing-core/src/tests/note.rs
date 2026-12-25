//! Note leader rendering over the DVP fixtures: tip snapping, the underline
//! the leader bends into from either side and the lost-target status. The
//! symbol at the tip has its own tests in `symbols`.

mod symbols;

use std::collections::HashMap;
use std::path::Path;

use export_2d::{text, Primitive};

use crate::annotate;
use crate::doc::features::{
    Anchor, AnchorRole, BaseViewDef, DetailViewDef, DrawingFeature, Extreme, NamedView, NoteAttach,
    NoteDef, NoteLeader, Ratio, SourceKind, SourceRef, TextDef, ViewOrientation,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::layout::{plan_views, Placement};
use crate::projection::{
    decode, Body, Curve2d, EdgeGeom, EdgeRow, FaceRow, Frame, Projection, Region, RegionCurve,
    RegionLoop, Segment as DrawnSegment, SurfaceFacts,
};
use crate::render::{Deriver, PickTarget, ProjectionStore};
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

fn base_doc(note: NoteDef) -> DrawingDoc {
    let mut doc = DrawingDoc::new_default();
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
    let mut doc = base_doc(NoteDef {
        attach: NoteAttach::View(Ref::new("v1")),
        at: [0.0, 0.0],
        text: content.to_string(),
        leader: NoteLeader {
            anchor: None,
            at: [0.0, 0.0],
        },
        leader_style: None,
    });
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
    let doc = base_doc(NoteDef {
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
        leader_style: None,
    });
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

/// The leader and the underline, the only lines a note adds to its text.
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
            // The symbol and the unpainted tip, asserted on their own.
            Primitive::LwPolyline { style, .. } if style.pick.as_deref() == Some("n:n1") => None,
            Primitive::Circle { style, .. }
                if matches!(style.pick.as_deref(), Some("n:n1" | "n:n1:tip")) =>
            {
                None
            }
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
    let width = text::width("NOTE", style::TEXT_NORMAL_MM);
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
    let height = style::TEXT_NORMAL_MM;
    let last_baseline = fixture.text_at[1] - 2.0 * height * text::LINE_ADVANCE;
    assert!((underline.0[1] - (last_baseline - style::NOTE_UNDERLINE_GAP_MM)).abs() <= 1e-9);
    assert!(
        (underline.1[0] - underline.0[0] - text::width("ALL OUTER EDGES", height)).abs() <= 1e-9
    );
}

#[test]
fn a_face_leader_ends_on_the_cut_curve() {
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
                    face: Some(0),
                }],
            }],
        }],
        threads: Vec::new(),
        hlr_ms: 0.0,
    };
    let doc = base_doc(NoteDef {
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
        leader_style: None,
    });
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
        &base_doc(NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [0.0, 0.0],
            text: "NOTE".to_string(),
            leader: NoteLeader {
                anchor: None,
                at: [0.0, 0.0],
            },
            leader_style: None,
        }),
        &projection,
    );
    let (query, _, _) = edge_line(&projection, &placement);
    let doc = base_doc(NoteDef {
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
        leader_style: None,
    });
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
    let mut doc = base_doc(NoteDef {
        attach: NoteAttach::View(Ref::new("v1")),
        at: [0.0, 0.0],
        text: "HOLE".to_string(),
        leader: NoteLeader {
            anchor: None,
            at: [0.0, 0.0],
        },
        leader_style: None,
    });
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
    let mut doc = base_doc(NoteDef {
        attach: NoteAttach::View(Ref::new("v1")),
        at: [30.0, 20.0],
        text: "NOTE".to_string(),
        leader: free_leader([4.0, -3.0]),
        leader_style: None,
    });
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
    let mut doc = base_doc(NoteDef {
        attach: NoteAttach::Sheet(Ref::new("s1")),
        at: [60.0, 50.0],
        text: "SEE SHEET 2".to_string(),
        leader: free_leader([40.0, 30.0]),
        leader_style: None,
    });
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

/// One leader dropped on a drawn element of the base view `v1`: the document
/// it is stored in and the projection it is drawn over.
struct LeaderCase {
    doc: DrawingDoc,
    projection: Projection,
    placement: Placement,
}

impl LeaderCase {
    fn new(projection: Projection, named: NamedView, ratio: Ratio) -> Self {
        let mut doc = base_doc(NoteDef {
            attach: NoteAttach::View(Ref::new("v1")),
            at: [30.0, 30.0],
            text: "NOTE".to_string(),
            leader: free_leader([0.0, 0.0]),
            leader_style: None,
        });
        if let Some(DrawingFeature::BaseView { base_view, .. }) = doc.feature_mut("v1") {
            base_view.orientation = ViewOrientation::Named { named };
            base_view.scale = Some(ratio);
        }
        let placement = placement_of(&doc, &projection);
        Self {
            doc,
            projection,
            placement,
        }
    }

    fn front(name: &str) -> Self {
        Self::new(fixture(name), NamedView::Front, Ratio(1, 1))
    }

    /// Where a stored leader draws its tip, which must be a healthy one.
    fn drawn(&self, anchor: Anchor, at: [f64; 2]) -> [f64; 2] {
        let mut doc = self.doc.clone();
        let mut resolutions = ResolutionStore::default();
        resolved(&mut resolutions, &anchor.r#ref);
        note_mut(&mut doc).leader = NoteLeader {
            anchor: Some(anchor),
            at: local(&self.placement, at),
        };
        let deriver = rendered(&doc, self.projection.clone(), resolutions);
        let notes = &deriver.model().views[0].notes;
        assert_eq!(
            notes.reports[0].status, "ok",
            "{:?}",
            notes.reports[0].message
        );
        tip_of(&notes.primitives, "n1")
    }

    /// Click a pick as the note tool does: the point the pick promises must be
    /// the point the stored leader draws.
    fn clicked(&self, pick: &PickTarget, click: [f64; 2]) -> (AnchorRole, [f64; 2]) {
        let hit = annotate::leader_anchor_at(pick, &self.placement, &self.projection, click)
            .expect("the element takes a leader");
        let role = hit.anchor.role.clone();
        assert_near(self.drawn(hit.anchor, click), hit.tip);
        (role, hit.tip)
    }

    fn sheet(&self, view: [f64; 2]) -> [f64; 2] {
        self.placement.model_to_sheet(view)
    }

    fn edge_pick(&self, index: usize) -> PickTarget {
        PickTarget::Edge {
            view: "v1".to_string(),
            minted: self.edge_ref(index),
            instance: None,
        }
    }

    fn edge_ref(&self, index: usize) -> String {
        self.projection
            .edge_query(&self.projection.edges[index])
            .expect("a minted query")
            .to_string()
    }
}

/// The cylinder of radius 5 and height 20 seen from the side.
const CYLINDER_WALL: usize = 2;

#[test]
fn a_click_on_a_boss_side_puts_the_tip_at_the_click() {
    let case = LeaderCase::front("cylinder-front");
    let face = case
        .projection
        .face_query(&case.projection.faces[CYLINDER_WALL])
        .expect("a minted query")
        .to_string();
    for (x, side) in [(-5.0, Extreme::XMin), (5.0, Extreme::XMax)] {
        let pick = PickTarget::Outline {
            view: "v1".to_string(),
            face: face.clone(),
            index: 0,
            bbox: crate::layout::Bbox {
                min: case.sheet([x, 0.0]),
                max: case.sheet([x, 20.0]),
            },
            extreme: None,
            instance: None,
        };
        let click = case.sheet([x, 8.0]);
        let (role, tip) = case.clicked(&pick, click);
        assert_eq!(role, AnchorRole::Outline { extreme: side });
        assert_near(tip, click);
    }
}

#[test]
fn a_leader_ignores_where_a_dimension_would_take_an_outline() {
    // A dimension reads the middle of a side, a cone's reference circle and a
    // sphere's centre. Every pick is the rendered one, with its stored extreme.
    let (sin, cos) = 30.0_f64.to_radians().sin_cos();
    let side = |sign: f64, from: f64, to: f64| {
        let at = |along: f64| {
            [
                cos * along - sin * 5.0 * sign,
                sin * along + cos * 5.0 * sign,
            ]
        };
        Curve2d::Line {
            p0: at(from),
            p1: at(to),
        }
    };
    let half = std::f64::consts::FRAC_1_SQRT_2;
    let pin = SurfaceFacts::Cylinder {
        origin: [0.0; 3],
        axis: [cos, sin, 0.0],
        radius: 5.0,
    };
    let cone = |axis: [f64; 3]| SurfaceFacts::Cone {
        origin: [80.0, 0.0, 0.0],
        axis,
        radius: 6.0,
        semi_angle: 0.5_f64.atan(),
    };
    let taper = [([86.0, 0.0], [82.0, 8.0]), ([74.0, 0.0], [78.0, 8.0])]
        .map(|(p0, p1)| Curve2d::Line { p0, p1 });
    let ball = SurfaceFacts::Sphere {
        origin: [120.0, 0.0, 0.0],
        axis: [0.0, 1.0, 0.0],
        radius: 9.0,
    };
    let half_circle = |start: f64| Curve2d::Arc {
        center: [120.0, 0.0],
        radius: 9.0,
        angle_start: start,
        angle_end: start + std::f64::consts::PI,
    };
    let round = [half_circle(0.0), half_circle(std::f64::consts::PI)];
    // One side of the pin is drawn in two pieces.
    let pin_sides = vec![
        side(1.0, 0.0, 15.0),
        side(1.0, 15.0, 40.0),
        side(-1.0, 0.0, 40.0),
    ];
    for (facts, curves) in [
        (pin, pin_sides),
        (cone([0.0, 1.0, 0.0]), taper.to_vec()),
        (cone([0.0, half, half]), taper.to_vec()),
        (ball, round.to_vec()),
    ] {
        let mut projection = fixture("box-front");
        projection.edges.clear();
        projection.vertices.clear();
        projection.faces.truncate(1);
        projection.faces[0].facts = facts.clone();
        projection.segments = curves
            .iter()
            .map(|curve| DrawnSegment {
                class: 0x11,
                source_kind: 1,
                source: 0,
                curve: curve.clone(),
            })
            .collect();
        let case = LeaderCase::new(projection, NamedView::Front, Ratio(1, 1));
        let deriver = rendered(
            &case.doc,
            case.projection.clone(),
            ResolutionStore::default(),
        );
        for (piece, curve) in curves.iter().enumerate() {
            let pick = deriver
                .model()
                .picks
                .values()
                .find(|pick| {
                    matches!(pick, PickTarget::Outline { index, .. } if *index as usize == piece)
                })
                .expect("the piece is drawn");
            for t in [0.02, 0.4, 0.97] {
                let on = match curve {
                    Curve2d::Line { p0, p1 } => {
                        [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]
                    }
                    Curve2d::Arc {
                        center,
                        radius,
                        angle_start,
                        angle_end,
                    } => {
                        let angle = angle_start + (angle_end - angle_start) * t;
                        [
                            center[0] + radius * angle.cos(),
                            center[1] + radius * angle.sin(),
                        ]
                    }
                    other => panic!("no such outline here: {other:?}"),
                };
                let click = case.sheet(on);
                let (role, tip) = case.clicked(pick, click);
                assert!(matches!(role, AnchorRole::Outline { .. }), "{facts:?}");
                assert_near(tip, click);
            }
        }
    }
}

#[test]
fn a_click_near_an_edges_end_or_middle_stays_where_it_is() {
    let case = LeaderCase::front("box-hole-front");
    // The 40 mm bottom edge, which the dimension tool reads as start, mid and
    // end at these clicks.
    for x in [1.0, 21.0, 39.0] {
        let click = case.sheet([x, 0.0]);
        let (role, tip) = case.clicked(&case.edge_pick(2), click);
        assert_eq!(role, AnchorRole::Whole);
        assert_near(tip, click);
    }
}

#[test]
fn a_small_holes_leader_ends_on_its_rim() {
    // The radius 4 hole at 1:4 is 1 mm on paper, wholly inside the dimension
    // tool's reach for its centre.
    let case = LeaderCase::new(fixture("box-hole-front"), NamedView::Front, Ratio(1, 4));
    let click = case.sheet([20.0, 19.0]);
    let (role, tip) = case.clicked(&case.edge_pick(13), click);
    assert_eq!(role, AnchorRole::Whole);
    assert_near(tip, click);
}

#[test]
fn an_arc_leader_never_leaves_the_drawn_arc() {
    // The fillet of radius 3 about (3, 3) that runs from (0, 3) to (3, 0).
    let case = LeaderCase::front("fillet-block-front");
    let reach = 3.0 - 3.0 * std::f64::consts::FRAC_1_SQRT_2;
    let on = case.sheet([reach, reach]);
    assert_near(case.clicked(&case.edge_pick(14), on).1, on);
    // Beyond the arc's end the full circle would be nearer than the arc.
    let beyond = case.sheet([4.0, 0.2]);
    assert_near(
        case.clicked(&case.edge_pick(14), beyond).1,
        case.sheet([3.0, 0.0]),
    );
}

#[test]
fn a_leader_lands_on_an_ellipse_and_on_a_spline() {
    // A circle seen obliquely, then the same drawn curve from an elliptic edge,
    // which no dimension can read.
    let mut projection = fixture("box-hole-iso");
    let circle = 13;
    let (center, a, b, rotation, t0) = projection
        .segments
        .iter()
        .find_map(|segment| match segment.curve {
            Curve2d::Ellipse {
                center,
                a,
                b,
                rotation,
                t0,
                ..
            } if segment.source == circle => Some((center, a, b, rotation, t0)),
            _ => None,
        })
        .expect("the hole draws as an ellipse");
    let on = crate::layout::ellipse_point(center, a, b, rotation, t0 + 0.3);
    for elliptic in [false, true] {
        if elliptic {
            projection.edges[circle as usize].geom = EdgeGeom::Ellipse {
                center: [0.0; 3],
                axis: [0.0, 0.0, 1.0],
                x_axis: [1.0, 0.0, 0.0],
                a,
                b,
                angle_start: 0.0,
                angle_end: std::f64::consts::TAU,
            };
        }
        let case = LeaderCase::new(projection.clone(), NamedView::Iso, Ratio(1, 1));
        let click = case.sheet(on);
        assert_near(
            case.clicked(&case.edge_pick(circle as usize), click).1,
            click,
        );
    }

    let case = LeaderCase::front("spline-block-front");
    // Halfway along one chord of the drawn polyline.
    let click = case.sheet([(9.078125 + 7.875) / 2.0, (1.96875 + 3.375) / 2.0]);
    assert_near(case.clicked(&case.edge_pick(5), click).1, click);
}

#[test]
fn a_section_leader_lands_on_the_clicked_piece_of_a_cut_wall() {
    let piece = |y: f64| RegionCurve {
        curve: Curve2d::Line {
            p0: [0.0, y],
            p1: [10.0, y],
        },
        face: Some(0),
    };
    let mut projection = fixture("box-front");
    projection.regions = vec![Region {
        body: 0,
        loops: vec![RegionLoop {
            outer: true,
            curves: vec![piece(2.0), piece(6.0)],
        }],
    }];
    let face = projection
        .face_query(&projection.faces[0])
        .expect("a minted query")
        .to_string();
    let case = LeaderCase::new(projection, NamedView::Front, Ratio(1, 1));
    let pick = PickTarget::SectionEdge {
        view: "v1".to_string(),
        face,
        instance: None,
    };
    for y in [2.0, 6.0] {
        let click = case.sheet([3.0, y]);
        let (role, tip) = case.clicked(&pick, click);
        assert_eq!(role, AnchorRole::SectionEdge { extreme: None });
        assert_near(tip, click);
    }
}

#[test]
fn an_authored_point_role_points_at_its_point() {
    let case = LeaderCase::front("box-hole-front");
    let anchor = |index: usize, role: AnchorRole| Anchor {
        r#ref: case.edge_ref(index),
        role,
        instance: None,
    };
    let at = case.sheet([11.0, 3.0]);
    let EdgeGeom::Line { start, end } = case.projection.edges[2].geom else {
        panic!("the bottom edge is a line");
    };
    let frame = case.placement.frame;
    for (role, point) in [
        (AnchorRole::Start, project(frame, start)),
        (AnchorRole::End, project(frame, end)),
        (AnchorRole::Mid, [20.0, 0.0]),
    ] {
        assert_near(case.drawn(anchor(2, role), at), case.sheet(point));
    }
    assert_near(
        case.drawn(anchor(13, AnchorRole::Center), at),
        case.sheet([20.0, 15.0]),
    );
}

#[test]
fn an_edge_without_a_drawn_curve_keeps_its_analytic_point() {
    let mut projection = fixture("box-hole-front");
    projection.segments.retain(|segment| segment.source != 2);
    let case = LeaderCase::new(projection, NamedView::Front, Ratio(1, 1));
    let anchor = Anchor {
        r#ref: case.edge_ref(2),
        role: AnchorRole::Whole,
        instance: None,
    };
    let at = case.sheet([11.0, -4.0]);
    assert_near(case.drawn(anchor, at), case.sheet([11.0, 0.0]));
}

/// The bottom edge, seen up to x 15 and hidden behind something after it.
fn half_hidden_edge() -> Projection {
    let mut projection = fixture("box-hole-front");
    projection.segments.retain(|segment| segment.source != 2);
    for (class, from, to) in [(0x03, 0.0, 15.0), (0x02, 15.0, 40.0)] {
        projection.segments.push(DrawnSegment {
            class,
            source_kind: 0,
            source: 2,
            curve: Curve2d::Line {
                p0: [from, 0.0],
                p1: [to, 0.0],
            },
        });
    }
    projection
}

#[test]
fn a_tip_keeps_to_the_drawn_part_of_an_edge() {
    let projection = half_hidden_edge();
    let mut case = LeaderCase::new(projection, NamedView::Front, Ratio(1, 1));
    let click = case.sheet([16.0, 0.0]);
    assert_near(case.clicked(&case.edge_pick(2), click).1, click);

    if let Some(DrawingFeature::BaseView { base_view, .. }) = case.doc.feature_mut("v1") {
        base_view.hidden_lines = Some(false);
    }
    case.placement = placement_of(&case.doc, &case.projection);
    let click = case.sheet([16.0, 0.0]);
    assert_near(
        case.clicked(&case.edge_pick(2), click).1,
        case.sheet([15.0, 0.0]),
    );
}

#[test]
fn hiding_lines_on_an_open_drawing_moves_a_tip_off_the_hidden_stretch() {
    let projection = half_hidden_edge();
    let case = LeaderCase::new(projection, NamedView::Front, Ratio(1, 1));
    let mut doc = case.doc.clone();
    note_mut(&mut doc).leader = NoteLeader {
        anchor: Some(Anchor {
            r#ref: case.edge_ref(2),
            role: AnchorRole::Whole,
            instance: None,
        }),
        at: local(&case.placement, case.sheet([16.0, 0.0])),
    };
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, &case.edge_ref(2));
    let mut store = ProjectionStore::default();
    // One deriver throughout, so a kept notes group would show the old tip.
    let mut deriver = Deriver::new();
    for (hidden, x) in [(true, 16.0), (false, 15.0)] {
        if let Some(DrawingFeature::BaseView { base_view, .. }) = doc.feature_mut("v1") {
            base_view.hidden_lines = Some(hidden);
        }
        let request = crate::render::projection_requests(&doc).remove(0);
        store.insert_decoded("v1", &request.key, GENERATION, case.projection.clone());
        deriver.update(&doc, &mut store, &resolutions);
        let notes = &deriver.model().views[0].notes;
        assert_near(tip_of(&notes.primitives, "n1"), case.sheet([x, 0.0]));
    }
}

#[test]
fn a_leader_stays_on_the_instance_it_was_dropped_on() {
    // Two instances of one part share every query and differ by their path.
    let mut projection = fixture("box-front");
    let path = |name: &str, projection: &mut Projection| {
        projection.strings.push(name.to_string());
        Some(projection.strings.len() as u32 - 1)
    };
    let first = path("left", &mut projection);
    let second = path("right", &mut projection);
    projection.bodies = vec![
        Body {
            id: 0,
            instance_path: first,
        },
        Body {
            id: 1,
            instance_path: second,
        },
    ];
    let edge = |body: u32, x: f64| EdgeRow {
        body,
        query: projection.edges[0].query,
        geom: EdgeGeom::Line {
            start: [x, 0.0, 0.0],
            end: [x, 10.0, 0.0],
        },
    };
    projection.edges = vec![edge(0, 0.0), edge(1, 30.0)];
    projection.segments = [0.0, 30.0]
        .into_iter()
        .zip(0..)
        .map(|(x, source)| DrawnSegment {
            class: 0x03,
            source_kind: 0,
            source,
            curve: Curve2d::Line {
                p0: [x, 0.0],
                p1: [x, 10.0],
            },
        })
        .collect();
    let case = LeaderCase::new(projection, NamedView::Front, Ratio(1, 1));
    // Nearer the left instance's edge, but dropped on the right one's.
    let hint = case.sheet([10.0, 4.0]);
    for (instance, x) in [("left", 0.0), ("right", 30.0)] {
        let pick = PickTarget::Edge {
            view: "v1".to_string(),
            minted: case.edge_ref(0),
            instance: Some(instance.to_string()),
        };
        let hit = annotate::leader_anchor_at(&pick, &case.placement, &case.projection, hint)
            .expect("the edge takes a leader");
        assert_eq!(hit.anchor.instance.as_deref(), Some(instance));
        assert_near(hit.tip, case.sheet([x, 4.0]));
    }
}

#[test]
fn a_leader_in_a_detail_view_lands_at_the_click_in_its_own_scale() {
    let case = LeaderCase::front("box-hole-front");
    let mut doc = case.doc.clone();
    doc.features.push(DrawingFeature::DetailView {
        id: "d1".to_string(),
        label: None,
        visible: None,
        detail_view: DetailViewDef {
            parent: Ref::new("v1"),
            center: [20.0, 15.0],
            radius: 8.0,
            scale: Ratio(3, 1),
            sheet: Ref::new("s1"),
            at: [320.0, 100.0],
            letter: None,
        },
    });
    let map = HashMap::from([("v1".to_string(), &case.projection)]);
    let detail = plan_views(&doc, &map)
        .into_iter()
        .find(|placement| placement.id == "d1")
        .expect("the detail is placed");
    let pick = PickTarget::Edge {
        view: "d1".to_string(),
        minted: case.edge_ref(13),
        instance: None,
    };
    // The top of the radius 4 rim, enlarged three times.
    let click = detail.model_to_sheet([20.0, 19.0]);
    assert_near(click, [320.0, 112.0]);
    let hit = annotate::leader_anchor_at(&pick, &detail, &case.projection, click)
        .expect("the rim takes a leader");
    assert_near(hit.tip, click);

    let note = note_mut(&mut doc);
    note.attach = NoteAttach::View(Ref::new("d1"));
    note.leader = NoteLeader {
        at: local(&detail, click),
        anchor: Some(hit.anchor),
    };
    let mut resolutions = ResolutionStore::default();
    resolved(&mut resolutions, &case.edge_ref(13));
    let deriver = rendered(&doc, case.projection.clone(), resolutions);
    let view = deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == "d1")
        .expect("the detail draws");
    assert_eq!(view.notes.reports[0].status, "ok");
    assert_near(tip_of(&view.notes.primitives, "n1"), click);
}

#[test]
fn only_an_ambiguous_reference_loses_a_leader_not_an_ambiguous_outline() {
    // Two outline pieces reach the same extreme, which no dimension can choose
    // between; a leader takes the clicked one.
    let mut projection = fixture("box-front");
    projection.segments.extend([2.0, 6.0].map(|y| DrawnSegment {
        class: 0x11,
        source_kind: 1,
        source: 0,
        curve: Curve2d::Line {
            p0: [0.0, y],
            p1: [10.0, y],
        },
    }));
    let face = projection
        .face_query(&projection.faces[0])
        .expect("a minted query")
        .to_string();
    let case = LeaderCase::new(projection, NamedView::Front, Ratio(1, 1));
    let anchor = Anchor {
        r#ref: face.clone(),
        role: AnchorRole::Outline {
            extreme: Extreme::XMax,
        },
        instance: None,
    };
    let at = case.sheet([3.0, 6.0]);
    assert_near(case.drawn(anchor.clone(), at), at);

    let mut doc = case.doc.clone();
    note_mut(&mut doc).leader = NoteLeader {
        anchor: Some(anchor),
        at: local(&case.placement, at),
    };
    let mut resolutions = ResolutionStore::default();
    resolutions.merge(
        SOURCE,
        GENERATION,
        [ResolutionRow {
            query: face,
            status: ResolutionStatus::Ambiguous,
            minted: None,
            instance: None,
            message: None,
        }],
    );
    let deriver = rendered(&doc, case.projection.clone(), resolutions);
    let report = &deriver.model().views[0].notes.reports[0];
    assert_eq!(report.status, "error");
    assert_eq!(report.message.as_deref(), Some("Leader target lost"));
}

#[test]
fn a_pick_that_is_no_element_takes_no_leader() {
    let case = LeaderCase::front("box-front");
    let pick = PickTarget::Dimension {
        feature: "d1".to_string(),
        view: "v1".to_string(),
    };
    assert!(
        annotate::leader_anchor_at(&pick, &case.placement, &case.projection, [0.0, 0.0]).is_none()
    );
}

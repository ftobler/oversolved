//! The symbol a leader ends in: the default its tip asks for, the override the
//! note stores, and what it looks like on the sheet and in every export.

use crate::doc::features::LeaderStyle;

use super::*;

const STYLES: [LeaderStyle; 3] = [LeaderStyle::None, LeaderStyle::Arrow, LeaderStyle::Dot];

/// The painted symbols of note `n1`: arrowheads as their three corners, and
/// dots as centre and radius.
#[derive(Debug, Default)]
struct Symbols {
    arrows: Vec<Vec<[f64; 2]>>,
    dots: Vec<([f64; 2], f64)>,
}

impl Symbols {
    fn of(primitives: &[Primitive]) -> Self {
        let mut found = Self::default();
        for primitive in primitives {
            if primitive.style().pick.as_deref() != Some("n:n1") {
                continue;
            }
            match primitive {
                Primitive::LwPolyline { points, closed, .. } => {
                    assert!(closed, "only a closed shape is filled");
                    assert_eq!(primitive.style().id, style::DIM);
                    found.arrows.push(points.clone());
                }
                Primitive::Circle { centre, radius, .. } => {
                    assert_eq!(primitive.style().id, style::DIM);
                    found.dots.push((*centre, *radius));
                }
                _ => {}
            }
        }
        found
    }

    /// Exactly the symbol `style` names, on `tip` at the end of a leader that
    /// comes from `from`.
    fn assert_is(&self, style: LeaderStyle, tip: [f64; 2], from: [f64; 2]) {
        let (arrows, dots) = match style {
            LeaderStyle::None => (0, 0),
            LeaderStyle::Arrow => (1, 0),
            LeaderStyle::Dot => (0, 1),
        };
        assert_eq!((self.arrows.len(), self.dots.len()), (arrows, dots));
        for points in &self.arrows {
            let [point, left, right] = points.as_slice() else {
                panic!("an arrowhead is a triangle: {points:?}");
            };
            assert_near(*point, tip);
            let base = [(left[0] + right[0]) / 2.0, (left[1] + right[1]) / 2.0];
            let head = style::arrow_head();
            let along = head.length_mm / distance(tip, from);
            assert_near(
                base,
                [
                    tip[0] + (from[0] - tip[0]) * along,
                    tip[1] + (from[1] - tip[1]) * along,
                ],
            );
            assert!((distance(*left, *right) - 2.0 * head.half_width_mm).abs() <= 1e-9);
        }
        for (centre, radius) in &self.dots {
            assert_near(*centre, tip);
            assert_eq!(*radius, 0.5);
        }
    }
}

/// `case`'s note with its text at sheet point `text_at` and its tip at `tip`.
fn noted(
    case: &LeaderCase,
    anchor: Option<Anchor>,
    tip: [f64; 2],
    text_at: [f64; 2],
    style: Option<LeaderStyle>,
) -> Deriver {
    let mut doc = case.doc.clone();
    let mut resolutions = ResolutionStore::default();
    if let Some(anchor) = &anchor {
        resolved(&mut resolutions, &anchor.r#ref);
    }
    let note = note_mut(&mut doc);
    note.at = local(&case.placement, text_at);
    note.leader = NoteLeader {
        anchor,
        at: local(&case.placement, tip),
    };
    note.leader_style = style;
    rendered(&doc, case.projection.clone(), resolutions)
}

/// The view note drawn as `expected`, leader end included.
fn assert_drawn(deriver: &Deriver, expected: LeaderStyle, tip: [f64; 2]) {
    let (leader, _) = leader_and_underline(deriver);
    assert_near(leader.0, tip);
    let notes = &deriver.model().views[0].notes;
    Symbols::of(&notes.primitives).assert_is(expected, tip, leader.1);
}

fn edge_anchor(case: &LeaderCase) -> Anchor {
    Anchor {
        r#ref: case.edge_ref(2),
        role: AnchorRole::Whole,
        instance: None,
    }
}

/// A sheet note with a free tip.
fn sheet_note(text_at: [f64; 2], tip: [f64; 2], style: Option<LeaderStyle>) -> Deriver {
    let doc = base_doc(NoteDef {
        attach: NoteAttach::Sheet(Ref::new("s1")),
        at: text_at,
        text: "NOTE".to_string(),
        leader: free_leader(tip),
        leader_style: style,
    });
    rendered(&doc, fixture("box-front"), ResolutionStore::default())
}

#[test]
fn a_leader_on_an_edge_ends_in_an_arrow_from_either_side() {
    let case = LeaderCase::front("box-hole-front");
    let tip = case.sheet([11.0, 0.0]);
    for text_at in [
        [tip[0] + 25.0, tip[1] + 18.0],
        [tip[0] - 45.0, tip[1] - 18.0],
    ] {
        let deriver = noted(&case, Some(edge_anchor(&case)), tip, text_at, None);
        assert_drawn(&deriver, LeaderStyle::Arrow, tip);
    }
}

#[test]
fn a_leader_on_an_outline_or_a_section_edge_ends_in_an_arrow() {
    let case = LeaderCase::front("cylinder-front");
    let face = |case: &LeaderCase, index: usize, role: AnchorRole| Anchor {
        r#ref: case
            .projection
            .face_query(&case.projection.faces[index])
            .expect("a minted query")
            .to_string(),
        role,
        instance: None,
    };
    let outline = AnchorRole::Outline {
        extreme: Extreme::XMax,
    };
    let tip = case.sheet([5.0, 8.0]);
    let text_at = [tip[0] + 25.0, tip[1] + 18.0];
    let anchor = face(&case, CYLINDER_WALL, outline);
    let deriver = noted(&case, Some(anchor), tip, text_at, None);
    assert_drawn(&deriver, LeaderStyle::Arrow, tip);

    let mut projection = fixture("box-front");
    projection.regions = vec![Region {
        body: 0,
        loops: vec![RegionLoop {
            outer: true,
            curves: vec![RegionCurve {
                curve: Curve2d::Line {
                    p0: [0.0, 2.0],
                    p1: [10.0, 2.0],
                },
                face: Some(0),
            }],
        }],
    }];
    let case = LeaderCase::new(projection, NamedView::Front, Ratio(1, 1));
    let tip = case.sheet([3.0, 2.0]);
    let anchor = face(&case, 0, AnchorRole::SectionEdge { extreme: None });
    let deriver = noted(&case, Some(anchor), tip, text_at, None);
    assert_drawn(&deriver, LeaderStyle::Arrow, tip);
}

#[test]
fn a_free_tip_ends_in_a_dot_in_a_view_and_on_a_sheet() {
    let case = LeaderCase::front("box-hole-front");
    let tip = case.sheet([6.0, 6.0]);
    let deriver = noted(&case, None, tip, [tip[0] + 40.0, tip[1] + 30.0], None);
    assert_drawn(&deriver, LeaderStyle::Dot, tip);

    let deriver = sheet_note([60.0, 50.0], [40.0, 30.0], None);
    Symbols::of(&deriver.model().sheets[0].primitives).assert_is(
        LeaderStyle::Dot,
        [40.0, 30.0],
        [60.0, 50.0],
    );
}

#[test]
fn a_stored_style_wins_on_any_tip_and_the_row_names_both() {
    let case = LeaderCase::front("box-hole-front");
    let edge = case.sheet([11.0, 0.0]);
    let inside = case.sheet([6.0, 6.0]);
    for (anchor, tip, default) in [
        (Some(edge_anchor(&case)), edge, "arrow"),
        (None, inside, "dot"),
    ] {
        for style in STYLES {
            let text_at = [tip[0] + 40.0, tip[1] + 30.0];
            let deriver = noted(&case, anchor.clone(), tip, text_at, Some(style));
            assert_drawn(&deriver, style, tip);
            let rows: serde_json::Value =
                serde_json::from_str(&deriver.note_json()).expect("the note rows are JSON");
            assert_eq!(rows[0]["leader_style"], serde_json::json!(style));
            assert_eq!(rows[0]["leader_style_default"], default);
        }
    }
    let sheet = sheet_note([60.0, 50.0], [40.0, 30.0], Some(LeaderStyle::None));
    let row = &sheet.model().note_reports[0];
    assert_eq!(row.styles.leader_style, LeaderStyle::None);
    assert_eq!(row.styles.leader_style_default, LeaderStyle::Dot);
}

#[test]
fn a_lost_target_and_a_text_draw_no_symbol() {
    let case = LeaderCase::front("box-hole-front");
    for style in STYLES {
        let mut doc = case.doc.clone();
        let note = note_mut(&mut doc);
        note.leader.anchor = Some(edge_anchor(&case));
        note.leader_style = Some(style);
        doc.features.push(DrawingFeature::Text {
            id: "t1".to_string(),
            label: None,
            visible: None,
            text: TextDef {
                attach: NoteAttach::View(Ref::new("v1")),
                at: [50.0, 50.0],
                text: "PLAIN".to_string(),
            },
        });
        let mut resolutions = ResolutionStore::default();
        resolutions.merge(
            SOURCE,
            GENERATION,
            [ResolutionRow {
                query: case.edge_ref(2),
                status: ResolutionStatus::Unresolved,
                minted: None,
                instance: None,
                message: None,
            }],
        );
        let deriver = rendered(&doc, case.projection.clone(), resolutions);
        let notes = &deriver.model().views[0].notes;
        assert_eq!(notes.reports[0].status, "error");
        // The two texts, the view's label and the tip that repairs the note.
        for primitive in &notes.primitives {
            assert!(
                matches!(primitive, Primitive::Text { .. })
                    || primitive.style().pick.as_deref() == Some("n:n1:tip"),
                "{primitive:?}"
            );
        }
    }
}

#[test]
fn a_leader_without_a_length_has_no_arrowhead() {
    // The tip sits exactly where the leader meets the underline.
    let tip = [40.0, 30.0];
    let text_at = [tip[0], tip[1] + style::NOTE_UNDERLINE_GAP_MM];
    let deriver = sheet_note(text_at, tip, Some(LeaderStyle::Arrow));
    let sheet = &deriver.model().sheets[0];
    assert!(Symbols::of(&sheet.primitives).arrows.is_empty());
    let svg = deriver.export_sheet("s1").expect("exports");
    assert!(!svg.contains("NaN"));
}

#[test]
fn a_leader_shorter_than_an_arrowhead_has_none() {
    let head = style::arrow_head().length_mm;
    for (length, arrows) in [(head - 0.01, 0), (head + 0.01, 1)] {
        // The tip lies straight left of the place the leader meets the underline.
        let tip = [40.0, 30.0];
        let text_at = [tip[0] + length, tip[1] + style::NOTE_UNDERLINE_GAP_MM];
        let deriver = sheet_note(text_at, tip, Some(LeaderStyle::Arrow));
        let symbols = Symbols::of(&deriver.model().sheets[0].primitives);
        assert_eq!(symbols.arrows.len(), arrows, "a leader of {length} mm");
    }
}

#[test]
fn the_tip_disc_stays_on_top_of_the_symbol() {
    for style in [LeaderStyle::Arrow, LeaderStyle::Dot] {
        let deriver = sheet_note([60.0, 50.0], [40.0, 30.0], Some(style));
        let picks: Vec<&str> = deriver.model().sheets[0]
            .primitives
            .iter()
            .filter_map(|primitive| primitive.style().pick.as_deref())
            .filter(|pick| pick.starts_with("n:n1"))
            .collect();
        // The text, the leader, the underline and the symbol, then the tip.
        assert_eq!(picks, ["n:n1", "n:n1", "n:n1", "n:n1", "n:n1:tip"]);
    }
}

#[test]
fn every_export_writes_the_symbol_filled() {
    // The rest of the sheet has filled shapes too, so the bare leader is the
    // measure: what a style adds is its symbol.
    let counts = |style: LeaderStyle| {
        let deriver = sheet_note([60.0, 50.0], [40.0, 30.0], Some(style));
        let svg = deriver.export_sheet("s1").expect("the SVG exports");
        let pdf = deriver.export_pdf("NOTE").expect("the PDF exports").bytes;
        let pdf = String::from_utf8(pdf).expect("the PDF is ASCII");
        let dxf = deriver.export_dxf("s1", None).expect("the DXF exports");
        let dxf = String::from_utf8(dxf).expect("the DXF is UTF-8");
        [
            svg.matches("fill=\"#000000\"").count(),
            pdf.lines().filter(|line| *line == "f").count(),
            dxf.matches("0\nSOLID\n").count(),
        ]
    };
    let bare = counts(LeaderStyle::None);
    let added = |style| {
        let with = counts(style);
        [0, 1, 2].map(|format| with[format] - bare[format])
    };
    assert_eq!(added(LeaderStyle::Arrow), [1, 1, 1]);
    // DXF writes a filled circle as a fan of 16 triangles.
    assert_eq!(added(LeaderStyle::Dot), [1, 1, 16]);
}

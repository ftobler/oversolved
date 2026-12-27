//! Where extension lines start: 2 mm clear of the measured element, not of the
//! point the dimension is taken from. The views place model coordinates one to
//! one on the sheet, so every number here is sheet millimetres.

use export_2d::Primitive;

use crate::annotate::{self, DimensionContext, DimensionOut, DimensionStatus, Measurement};
use crate::doc::features::{
    Anchor, AnchorRole, DimKind, DimensionDef, Extreme, LastDimension, LengthUnit, NamedView,
};
use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::projection::{
    decode, Curve2d, EdgeGeom, EdgeRow, FaceRow, Projection, Segment, SurfaceFacts, Vec3, VertexRow,
};
use crate::resolutions::{ResolutionRow, ResolutionStatus, ResolutionStore};

use super::model_space::{def, measure, named, wedge, whole, GENERATION, SOURCE};

const HIDDEN_OUTLINE: u8 = 16;
const X: Vec3 = [1.0, 0.0, 0.0];
const Y: Vec3 = [0.0, 1.0, 0.0];

type Line = [[f64; 2]; 2];

fn empty() -> Projection {
    let mut projection = wedge();
    projection.strings.truncate(1);
    projection.edges.clear();
    projection.vertices.clear();
    projection.faces.clear();
    projection
}

fn query(projection: &mut Projection, name: &str) -> u32 {
    projection.strings.push(name.to_string());
    projection.strings.len() as u32 - 1
}

fn with_vertex(mut projection: Projection, name: &str, point: Vec3) -> Projection {
    let query = query(&mut projection, name);
    projection.vertices.push(VertexRow {
        body: 0,
        query,
        point,
    });
    projection
}

fn with_edge(mut projection: Projection, name: &str, geom: EdgeGeom) -> Projection {
    let query = query(&mut projection, name);
    projection.edges.push(EdgeRow {
        body: 0,
        query,
        geom,
    });
    projection
}

fn line_edge(start: Vec3, end: Vec3) -> EdgeGeom {
    EdgeGeom::Line { start, end }
}

/// An arc about the origin, face on in the front view, in degrees.
fn arc_edge(radius: f64, from: f64, to: f64) -> EdgeGeom {
    EdgeGeom::Circle {
        center: [0.0, 0.0, 0.0],
        radius,
        axis: [0.0, 0.0, 1.0],
        x_axis: X,
        angle_start: from.to_radians(),
        angle_end: to.to_radians(),
    }
}

fn rim(radius: f64, from: f64, to: f64) -> Projection {
    with_edge(empty(), "rim", arc_edge(radius, from, to))
}

/// An upright hidden bore of radius 4.25 whose rulings run from y = -10 to 10.
fn bore() -> Projection {
    let mut projection = empty();
    let query = query(&mut projection, "bore");
    projection.faces.push(FaceRow {
        body: 0,
        query,
        facts: SurfaceFacts::Cylinder {
            origin: [0.0, 10.0, 0.0],
            axis: Y,
            radius: 4.25,
        },
    });
    projection.segments = [-4.25, 4.25]
        .map(|x| Segment {
            class: HIDDEN_OUTLINE,
            source_kind: 1,
            source: 0,
            curve: Curve2d::Line {
                p0: [x, -10.0],
                p1: [x, 10.0],
            },
        })
        .to_vec();
    projection
}

fn role(name: &str, role: AnchorRole) -> Anchor {
    Anchor {
        role,
        ..whole(name)
    }
}

fn outlines(name: &str, extremes: [Extreme; 2]) -> [Anchor; 2] {
    extremes.map(|extreme| role(name, AnchorRole::Outline { extreme }))
}

fn one_to_one(projection: &Projection, view: NamedView) -> Placement {
    Placement {
        frame: ViewFrame::named(view),
        at: [0.0, 0.0],
        scale: 1.0,
        box_centre: [0.0, 0.0],
        origin_on_sheet: [0.0, 0.0],
        ..named(projection, view)
    }
}

fn linear(along: Vec3, a: Anchor, b: Option<Anchor>, text_at: [f64; 2]) -> DimensionDef {
    let mut def = def(DimKind::Linear, a, b);
    def.along = Some(along);
    def.text_at = text_at;
    def
}

fn across_circle(along: Vec3, text_at: [f64; 2]) -> DimensionDef {
    let mut def = linear(along, whole("rim"), None, text_at);
    def.kind = DimKind::Diameter;
    def
}

fn drawn(projection: &Projection, placement: &Placement, def: &DimensionDef) -> DimensionOut {
    let out = measure(projection, placement, def);
    assert_eq!(out.status, DimensionStatus::Ok, "{:?}", out.message);
    out
}

/// The straight strokes of a dimension. An angle has no straight dimension
/// line, so all of its are extension lines.
fn strokes(out: &DimensionOut) -> Vec<Line> {
    out.primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Line { a, b, .. } => Some([*a, *b]),
            _ => None,
        })
        .collect()
}

/// The strokes of a dimension that cross its dimension line, which are its
/// extension lines: `[start, end]` from the measured element outwards.
fn extensions(out: &DimensionOut, along: [f64; 2]) -> Vec<Line> {
    strokes(out)
        .into_iter()
        .filter(|[a, b]| {
            let run = [b[0] - a[0], b[1] - a[1]];
            (run[0] * along[1] - run[1] * along[0]).abs() > 1e-6
        })
        .collect()
}

fn front(projection: &Projection, def: &DimensionDef) -> Vec<Line> {
    let along = def.along.expect("a direction");
    let placement = one_to_one(projection, NamedView::Front);
    extensions(&drawn(projection, &placement, def), [along[0], along[1]])
}

fn assert_lines(got: &[Line], want: &[Line]) {
    assert_eq!(got.len(), want.len(), "{got:?}, want {want:?}");
    for (got, want) in got.iter().zip(want) {
        for (got, want) in got.iter().zip(want) {
            assert!(
                (got[0] - want[0]).hypot(got[1] - want[1]) <= 1e-3,
                "got {got:?}, want {want:?}"
            );
        }
    }
}

#[test]
fn a_tangent_line_starts_two_millimetres_off_the_rim() {
    // sqrt(4 r + 4) along the tangent.
    for (radius, start) in [(8.5, 6.164), (40.0, 12.806)] {
        let projection = rim(radius, 0.0, 360.0);
        let below = front(&projection, &across_circle(X, [0.0, -60.0]));
        assert_lines(
            &below,
            &[
                [[-radius, -start], [-radius, -62.0]],
                [[radius, -start], [radius, -62.0]],
            ],
        );
        for [at, _] in &below {
            assert!((at[0].hypot(at[1]) - radius - 2.0).abs() <= 1e-9, "{at:?}");
        }
        let beside = front(&projection, &across_circle(Y, [60.0, 0.0]));
        assert_lines(
            &beside,
            &[
                [[start, -radius], [62.0, -radius]],
                [[start, radius], [62.0, radius]],
            ],
        );
    }
}

#[test]
fn the_view_scale_grows_the_rim_and_not_the_gap() {
    let projection = rim(4.25, 0.0, 360.0);
    let mut placement = one_to_one(&projection, NamedView::Front);
    placement.scale = 2.0;
    let def = across_circle(X, [0.0, -60.0]);
    let lines = extensions(&drawn(&projection, &placement, &def), [1.0, 0.0]);
    assert_lines(
        &lines,
        &[
            [[-8.5, -6.164], [-8.5, -62.0]],
            [[8.5, -6.164], [8.5, -62.0]],
        ],
    );
}

#[test]
fn an_arc_counts_only_where_it_is_drawn() {
    // The upper half: nothing of it lies below the measured points.
    let half = rim(40.0, 0.0, 180.0);
    assert_lines(
        &front(&half, &across_circle(X, [0.0, -60.0])),
        &[
            [[-40.0, -2.0], [-40.0, -62.0]],
            [[40.0, -2.0], [40.0, -62.0]],
        ],
    );
    assert_lines(
        &front(&half, &across_circle(X, [0.0, 60.0])),
        &[
            [[-40.0, 12.806], [-40.0, 62.0]],
            [[40.0, 12.806], [40.0, 62.0]],
        ],
    );
    // Running on 10 degrees below them, the arc is cleared at its end.
    let more = rim(40.0, -10.0, 190.0);
    let end = [
        40.0 * 10_f64.to_radians().cos(),
        -40.0 * 10_f64.to_radians().sin(),
    ];
    for [at, _] in front(&more, &across_circle(X, [0.0, -60.0])) {
        let gap = (at[0].abs() - end[0]).hypot(at[1] - end[1]);
        assert!((gap - 2.0).abs() <= 1e-9, "{at:?} is {gap} mm off the end");
        assert!(at[1] < end[1], "{at:?} starts beside the arc");
    }
}

#[test]
fn a_line_square_to_the_rim_starts_two_millimetres_along_it() {
    let projection = with_vertex(rim(10.0, 0.0, 90.0), "corner", [10.0, 20.0, 0.0]);
    let start = |text: [f64; 2]| {
        let def = linear(
            Y,
            role("rim", AnchorRole::Start),
            Some(role("corner", AnchorRole::Vertex)),
            text,
        );
        front(&projection, &def)[0]
    };
    assert_lines(&[start([40.0, 10.0])], &[[[12.0, 0.0], [42.0, 0.0]]]);
    // Into the circle, toward its centre.
    assert_lines(&[start([-40.0, 10.0])], &[[[8.0, 0.0], [-42.0, 0.0]]]);
}

#[test]
fn a_circle_centre_is_a_point() {
    let projection = with_vertex(rim(10.0, 0.0, 360.0), "corner", [30.0, 0.0, 0.0]);
    let def = linear(
        X,
        whole("rim"),
        Some(role("corner", AnchorRole::Vertex)),
        [15.0, -40.0],
    );
    assert_lines(
        &front(&projection, &def),
        &[[[0.0, -2.0], [0.0, -42.0]], [[30.0, -2.0], [30.0, -42.0]]],
    );
}

#[test]
fn half_of_a_short_extension_line_stays() {
    // 4 mm from the measured point and 2 mm past the dimension line: 6 mm, of
    // which the rim would take more than all.
    let projection = rim(40.0, 0.0, 360.0);
    assert_lines(
        &front(&projection, &across_circle(X, [0.0, -4.0])),
        &[[[-40.0, -3.0], [-40.0, -6.0]], [[40.0, -3.0], [40.0, -6.0]]],
    );
}

#[test]
fn a_bore_stays_dashed_over_its_whole_length() {
    let projection = bore();
    let [a, b] = outlines("bore", [Extreme::XMin, Extreme::XMax]);
    let at = |text: [f64; 2]| {
        let mut def = linear(X, a.clone(), Some(b.clone()), text);
        def.kind = DimKind::Diameter;
        def.along = None;
        let placement = one_to_one(&projection, NamedView::Front);
        extensions(&drawn(&projection, &placement, &def), [1.0, 0.0])
    };
    assert_lines(
        &at([0.0, -30.0]),
        &[
            [[-4.25, -12.0], [-4.25, -32.0]],
            [[4.25, -12.0], [4.25, -32.0]],
        ],
    );
    assert_lines(
        &at([0.0, 30.0]),
        &[[[-4.25, 12.0], [-4.25, 32.0]], [[4.25, 12.0], [4.25, 32.0]]],
    );
    assert_lines(&at([0.0, 5.0]), &[]);
}

#[test]
fn a_real_bore_stays_dashed_over_its_whole_length() {
    let projection = decode(include_bytes!("../../tests/fixtures/box-hole-top.dvp"))
        .expect("the fixture decodes");
    let (index, face) = projection
        .faces
        .iter()
        .enumerate()
        .find(|(_, face)| matches!(face.facts, SurfaceFacts::Cylinder { .. }))
        .expect("the bore");
    let rulings: Vec<Line> = projection
        .segments
        .iter()
        .filter(|segment| segment.source_kind == 1 && segment.source as usize == index)
        .filter_map(|segment| match segment.curve {
            Curve2d::Line { p0, p1 } => Some([p0, p1]),
            _ => None,
        })
        .collect();
    // The other ruling lies on the seam and HLR drops it. Both extension lines
    // still start below the bore.
    assert_eq!(rulings.len(), 1, "{rulings:?}");
    let low = rulings
        .iter()
        .flatten()
        .fold(f64::INFINITY, |low, point| low.min(point[1]));
    let name = projection.face_query(face).expect("a face query");
    let [a, b] = outlines(name, [Extreme::XMin, Extreme::XMax]);
    let mut across = def(DimKind::Diameter, a, Some(b));
    across.text_at = [0.0, low - 30.0];
    let placement = one_to_one(&projection, NamedView::Top);
    let lines = extensions(&drawn(&projection, &placement, &across), [1.0, 0.0]);
    assert_eq!(lines.len(), 2, "{lines:?}");
    for [start, end] in lines {
        assert!((start[1] - (low - 2.0)).abs() <= 1e-6, "{start:?}");
        assert!((end[1] - (low - 32.0)).abs() <= 1e-6, "{end:?}");
    }
}

#[test]
fn a_cone_side_that_is_not_drawn_borrows_no_slant() {
    let mut projection = empty();
    let query = query(&mut projection, "taper");
    projection.faces.push(FaceRow {
        body: 0,
        query,
        facts: SurfaceFacts::Cone {
            origin: [0.0, 0.0, 0.0],
            axis: Y,
            radius: 6.0,
            semi_angle: 0.5_f64.atan(),
        },
    });
    projection.segments = vec![Segment {
        class: HIDDEN_OUTLINE,
        source_kind: 1,
        source: 0,
        curve: Curve2d::Line {
            p0: [6.0, 0.0],
            p1: [2.0, 8.0],
        },
    }];
    // From the drawn right side to the left side's point at (-6, 0), with the
    // dimension line 30 mm up the drawn slant.
    let [left, right] = outlines("taper", [Extreme::XMin, Extreme::XMax]);
    let mut aligned = def(DimKind::Aligned, right, Some(left));
    let slant = [-1.0 / 5_f64.sqrt(), 2.0 / 5_f64.sqrt()];
    aligned.text_at = [6.0 + 30.0 * slant[0], 30.0 * slant[1]];
    let placement = one_to_one(&projection, NamedView::Front);
    let lines = extensions(
        &drawn(&projection, &placement, &aligned),
        [slant[1], -slant[0]],
    );
    assert_eq!(lines.len(), 2, "{lines:?}");
    let starts = [lines[0][0], lines[1][0]];
    let past = |end: [f64; 2]| [end[0] + 2.0 * slant[0], end[1] + 2.0 * slant[1]];
    for (got, want) in starts
        .into_iter()
        .zip([past([2.0, 8.0]), past([-6.0, 0.0])])
    {
        assert!(
            (got[0] - want[0]).hypot(got[1] - want[1]) <= 1e-9,
            "got {got:?}, want {want:?}"
        );
    }
}

#[test]
fn an_edge_along_the_extension_line_is_cleared_at_its_end() {
    let projection = with_vertex(
        with_edge(
            empty(),
            "side",
            line_edge([0.0, 0.0, 0.0], [0.0, 20.0, 0.0]),
        ),
        "corner",
        [30.0, 5.0, 0.0],
    );
    let horizontal = |text: [f64; 2]| {
        linear(
            X,
            whole("side"),
            Some(role("corner", AnchorRole::Vertex)),
            text,
        )
    };
    // From the middle of the edge the line would print over its lower half.
    assert_lines(
        &front(&projection, &horizontal([15.0, -30.0])),
        &[[[0.0, -2.0], [0.0, -32.0]], [[30.0, 3.0], [30.0, -32.0]]],
    );
    assert_lines(
        &front(&projection, &horizontal([15.0, 15.0])),
        &[[[30.0, 7.0], [30.0, 17.0]]],
    );
    // The distance from a corner to the edge as a line obeys the same rule.
    let mut aligned = horizontal([15.0, -30.0]);
    aligned.kind = DimKind::Aligned;
    aligned.along = None;
    let placement = one_to_one(&projection, NamedView::Front);
    assert_lines(
        &extensions(&drawn(&projection, &placement, &aligned), [1.0, 0.0]),
        &[[[0.0, -2.0], [0.0, -32.0]], [[30.0, 3.0], [30.0, -32.0]]],
    );
}

#[test]
fn corners_and_oblique_circles_keep_the_gap_to_their_point() {
    let projection = with_vertex(
        with_vertex(rim(10.0, 0.0, 360.0), "left", [0.0, 0.0, 0.0]),
        "right",
        [30.0, 0.0, 0.0],
    );
    let corners = linear(
        X,
        role("left", AnchorRole::Vertex),
        Some(role("right", AnchorRole::Vertex)),
        [15.0, -20.0],
    );
    assert_lines(
        &front(&projection, &corners),
        &[[[0.0, -2.0], [0.0, -22.0]], [[30.0, -2.0], [30.0, -22.0]]],
    );

    let placement = one_to_one(&projection, NamedView::Iso);
    let point = |p: Vec3| annotate::anchor::project(placement.frame, p);
    for (mut def, ends) in [
        (corners, [[0.0, 0.0, 0.0], [30.0, 0.0, 0.0]]),
        (
            across_circle(X, [0.0, 0.0]),
            [[-10.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
        ),
    ] {
        def.text_at = [0.0, -60.0];
        let along = point(X);
        let lines = extensions(&drawn(&projection, &placement, &def), along);
        assert_eq!(lines.len(), 2, "{lines:?}");
        for ([start, _], end) in lines.iter().zip(ends.map(point)) {
            let gap = (start[0] - end[0]).hypot(start[1] - end[1]);
            assert!((gap - 2.0).abs() <= 1e-9, "{start:?} is {gap} mm off");
        }
    }
}

/// The `lines` of a dimension drawn from its last state: once lost, once
/// pending. Both draw the same.
fn remembered(
    projection: &Projection,
    def: &DimensionDef,
    lines: impl Fn(&DimensionOut) -> Vec<Line>,
) -> Vec<Line> {
    let placement = one_to_one(projection, NamedView::Front);
    let last = drawn(projection, &placement, def)
        .measured
        .expect("a last state");
    recalled(projection, def, &last, lines)
}

/// The `lines` of a dimension drawn from the given last state, as in
/// [`remembered`].
fn recalled(
    projection: &Projection,
    def: &DimensionDef,
    last: &LastDimension,
    lines: impl Fn(&DimensionOut) -> Vec<Line>,
) -> Vec<Line> {
    let placement = one_to_one(projection, NamedView::Front);
    let mut gone = ResolutionStore::default();
    gone.merge(
        SOURCE,
        GENERATION,
        projection.strings.iter().map(|query| ResolutionRow {
            query: query.clone(),
            status: ResolutionStatus::Unresolved,
            minted: None,
            instance: None,
            message: None,
        }),
    );
    let [lost, pending] = [
        (Some(projection), gone, DimensionStatus::Error),
        (None, ResolutionStore::default(), DimensionStatus::Pending),
    ]
    .map(|(projection, resolutions, status)| {
        let out = annotate::dimension(&DimensionContext {
            id: "d1",
            def,
            projection,
            generation: Some(GENERATION),
            source_doc_id: SOURCE,
            resolutions: &resolutions,
            placement: &placement,
            cut_depth: None,
            unit: LengthUnit::Mm,
            dimension_label: "Dimension 1".to_string(),
            view_label: "View".to_string(),
            last: Some(last),
        });
        assert_eq!(out.status, status, "{:?}", out.message);
        lines(&out)
    });
    assert_lines(&pending, &lost);
    lost
}

#[test]
fn a_lost_or_pending_dimension_keeps_the_gap_to_its_points() {
    let upright = |out: &DimensionOut| extensions(out, [1.0, 0.0]);
    assert_lines(
        &remembered(
            &rim(40.0, 0.0, 360.0),
            &across_circle(X, [0.0, -60.0]),
            upright,
        ),
        &[
            [[-40.0, -2.0], [-40.0, -62.0]],
            [[40.0, -2.0], [40.0, -62.0]],
        ],
    );
    // Beside the bore the live dimension needs no extension lines. The last
    // state knows only the middle of each ruling, so it draws two.
    let [a, b] = outlines("bore", [Extreme::XMin, Extreme::XMax]);
    let mut across = def(DimKind::Diameter, a, Some(b));
    across.text_at = [0.0, 5.0];
    assert_lines(
        &remembered(&bore(), &across, upright),
        &[[[-4.25, 2.0], [-4.25, 7.0]], [[4.25, 2.0], [4.25, 7.0]]],
    );
}

/// The direction of edge `b` in [`corner`]; edge `a` runs along +x.
const ALONG_B: [f64; 2] = [0.6, 0.8];

/// Two edges whose lines meet at the origin, both starting 10 from it: `a`
/// ends at 40 and `b` at `b_end`.
fn corner(b_end: f64) -> Projection {
    let on_b = |along: f64| [ALONG_B[0] * along, ALONG_B[1] * along, 0.0];
    with_edge(
        with_edge(empty(), "a", line_edge([10.0, 0.0, 0.0], [40.0, 0.0, 0.0])),
        "b",
        line_edge(on_b(10.0), on_b(b_end)),
    )
}

/// The angle between two `edges` in both anchor orders, its text `radius` from
/// the origin on the bisector of the unit directions `between`.
fn angles(edges: [&str; 2], between: [[f64; 2]; 2], radius: f64) -> [DimensionDef; 2] {
    let middle = [between[0][0] + between[1][0], between[0][1] + between[1][1]];
    let reach = radius / middle[0].hypot(middle[1]);
    [edges, [edges[1], edges[0]]].map(|[a, b]| {
        let mut def = def(DimKind::Angle, whole(a), Some(whole(b)));
        def.text_at = [middle[0] * reach, middle[1] * reach];
        def
    })
}

/// The leg along the unit `ray` between two distances from the origin.
fn leg(ray: [f64; 2], [from, to]: [f64; 2]) -> Line {
    [from, to].map(|along| [ray[0] * along, ray[1] * along])
}

#[test]
fn an_angle_draws_a_leg_only_where_its_arc_misses_the_edge() {
    let right = [1.0, 0.0];
    let sector = [right, ALONG_B];
    let both = |reach: [f64; 2]| vec![leg(right, reach), leg(ALONG_B, reach)];
    for (case, b_end, between, radius, want) in [
        ("on both edges", 40.0, sector, 25.0, vec![]),
        ("past both edges", 40.0, sector, 60.0, both([42.0, 62.0])),
        ("before both edges", 40.0, sector, 6.0, both([8.0, 4.0])),
        (
            "half of a short leg",
            40.0,
            sector,
            41.0,
            both([41.5, 43.0]),
        ),
        (
            "past the shorter edge",
            20.0,
            sector,
            30.0,
            vec![leg(ALONG_B, [22.0, 32.0])],
        ),
        (
            "across the vertex",
            40.0,
            [ALONG_B, [-1.0, 0.0]],
            25.0,
            vec![leg(right, [8.0, -27.0])],
        ),
    ] {
        let projection = corner(b_end);
        let placement = one_to_one(&projection, NamedView::Front);
        for def in angles(["a", "b"], between, radius) {
            let got = strokes(&drawn(&projection, &placement, &def));
            println!("{case}, from {}: {got:?}", def.a.r#ref);
            assert_lines(&got, &want);
        }
    }
}

#[test]
fn the_view_scale_grows_the_edges_of_an_angle_and_not_its_gap() {
    let projection = corner(40.0);
    let mut placement = one_to_one(&projection, NamedView::Front);
    placement.scale = 2.0;
    for (radius, reach) in [(50.0, None), (100.0, Some([82.0, 102.0]))] {
        let want: Vec<Line> = reach
            .map(|reach| [[1.0, 0.0], ALONG_B].map(|ray| leg(ray, reach)))
            .into_iter()
            .flatten()
            .collect();
        for def in angles(["a", "b"], [[1.0, 0.0], ALONG_B], radius) {
            assert_lines(&strokes(&drawn(&projection, &placement, &def)), &want);
        }
    }
}

#[test]
fn an_angle_inside_the_part_draws_only_its_arc_and_arrows() {
    let projection = wedge();
    let placement = one_to_one(&projection, NamedView::Front);
    for [a, b] in [["bottom", "slope"], ["slope", "bottom"]] {
        let mut def = def(DimKind::Angle, whole(a), Some(whole(b)));
        def.text_at = [15.0, 8.0];
        let out = drawn(&projection, &placement, &def);
        assert_lines(&strokes(&out), &[]);
        let count = |wanted: fn(&Primitive) -> bool| {
            out.primitives.iter().filter(|drawn| wanted(drawn)).count()
        };
        assert_eq!(count(|drawn| matches!(drawn, Primitive::Arc { .. })), 1);
        assert_eq!(
            count(|drawn| matches!(drawn, Primitive::LwPolyline { .. })),
            2
        );
    }
}

#[test]
fn a_lost_or_pending_angle_draws_the_legs_it_had() {
    let projection = corner(20.0);
    let placement = one_to_one(&projection, NamedView::Front);
    for (radius, legs) in [(30.0, 1), (60.0, 2)] {
        for def in angles(["a", "b"], [[1.0, 0.0], ALONG_B], radius) {
            let live = strokes(&drawn(&projection, &placement, &def));
            assert_eq!(live.len(), legs, "{live:?}");
            assert_lines(&remembered(&projection, &def, strokes), &live);
        }
    }
}

#[test]
fn an_angle_stored_without_its_edges_ends_still_draws() {
    let measurement: Measurement = serde_json::from_value(serde_json::json!({
        "angle": {
            "vertex": [0.0, 0.0],
            "r1": [1.0, 0.0],
            "r2": ALONG_B,
            "sweep": 0.8_f64.atan2(0.6),
        }
    }))
    .expect("an angle without spans");
    let last = LastDimension {
        quantity: 0.8_f64.atan2(0.6).to_degrees(),
        measurement,
        swapped: false,
        designation: None,
    };
    let [def, _] = angles(["a", "b"], [[1.0, 0.0], ALONG_B], 25.0);
    assert_lines(
        &recalled(&corner(40.0), &def, &last, strokes),
        &[leg([1.0, 0.0], [2.0, 27.0]), leg(ALONG_B, [2.0, 27.0])],
    );
}

#[test]
fn a_unit_change_scales_the_edges_of_an_angle() {
    let angle = |factor: f64, spans: bool| {
        let ends = |span: Line| spans.then(|| span.map(|end| end.map(|at| at * factor)));
        Measurement::Angle {
            vertex: [1.0 * factor, 2.0 * factor],
            r1: [1.0, 0.0],
            r2: [0.0, 1.0],
            sweep: std::f64::consts::FRAC_PI_2,
            r1_span: ends([[3.0, 2.0], [7.0, 2.0]]),
            r2_span: ends([[1.0, 5.0], [1.0, 9.0]]),
        }
    };
    for spans in [true, false] {
        assert_eq!(angle(1.0, spans).scaled(4.0), angle(4.0, spans));
    }
}

#[test]
fn an_angle_in_the_isometric_measures_its_legs_on_the_projected_edges() {
    let projection = wedge();
    let placement = one_to_one(&projection, NamedView::Iso);
    let point = |p: Vec3| annotate::anchor::project(placement.frame, p);
    // The bottom edge, 30 long, and the left one, 21.96 long, share a corner.
    // Both draw foreshortened to sqrt(2/3), about 24.5 and 17.9, so an arc at
    // 21 meets the bottom edge and passes the end of the left one.
    let corner = point([0.0, 0.0, 10.0]);
    let foreshortened = (2.0_f64 / 3.0).sqrt();
    let [right, up] = [X, Y].map(|dir| point(dir).map(|part| part / foreshortened));
    let end = 21.96 * foreshortened;
    let want = leg(up, [end + 2.0, 23.0]).map(|at| [corner[0] + at[0], corner[1] + at[1]]);
    for mut def in angles(["bottom", "left"], [right, up], 21.0) {
        def.text_at = [corner[0] + def.text_at[0], corner[1] + def.text_at[1]];
        assert_lines(&strokes(&drawn(&projection, &placement, &def)), &[want]);
    }
}

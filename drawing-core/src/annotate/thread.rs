//! The standard representation of a cosmetic thread in a view.
//!
//! Hidden-line removal draws only real B-rep edges and silhouettes, so a tapped
//! hole shows its bore (the minor diameter) and nothing else. The thread's
//! major diameter and its end are not geometry; they are derived here from the
//! projection's thread table, the way centre marks are derived from circles.
//! Nothing is stored in the drawing document, and every primitive carries the
//! view's own pick (`v:<id>`), so a click on a thread line selects the view and
//! never a non-existent edge.
//!
//! Internal threads only: the thread table has no external entries. A view along
//! the bore (an end view) draws the major diameter as a three-quarter arc, a view
//! across it (a side view) as two lines with the thread end, and an oblique view
//! draws the same arc on the bore's visible mouth, as the ellipse it appears as.

use std::f64::consts::{FRAC_PI_2, TAU};

use export_2d::{Primitive, Style};

use crate::layout::Placement;
use crate::projection::{EdgeGeom, Projection, ThreadRow};
use crate::style::{self, LineOptions};

use super::anchor::project;
use super::model::{add3, cross, dot, length3, normalised, scale3, sub3};

/// How the bore axis meets the view.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ThreadView {
    /// The axis is parallel to the view normal: the bore is a circle.
    End,
    /// The axis lies in the view plane: the bore is a pair of parallel lines.
    Side,
    /// Anything between: the bore's mouth is an ellipse.
    Oblique,
}

/// The styles one thread's parts draw in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ThreadStyle {
    /// The major diameter: two lines in a side view, an arc in an end or an
    /// oblique view.
    pub major: u32,
    /// The thread end across the bore, a side-view part only.
    pub end: u32,
}

/// What a view draws for one thread, or `None` for nothing. One table so a
/// single test pins every row, the way `segment_style` is pinned.
///
/// ISO 6410-1 draws the major diameter thin and the thread end thick; the end
/// view shows a three-quarter thin arc when the bore is visible and nothing
/// when it is hidden, and an oblique view follows the end view. Where the bore
/// is hidden in a side view the whole representation is hidden lines, and absent
/// when hidden lines are off.
pub(crate) fn thread_style(
    view: ThreadView,
    bore_visible: bool,
    options: LineOptions,
) -> Option<ThreadStyle> {
    match (view, bore_visible) {
        (ThreadView::Side, true) => Some(ThreadStyle {
            major: style::THIN,
            end: style::VISIBLE,
        }),
        (ThreadView::Side, false) => options.hidden_lines.then_some(ThreadStyle {
            major: style::HIDDEN,
            end: style::HIDDEN,
        }),
        (ThreadView::End | ThreadView::Oblique, true) => Some(ThreadStyle {
            major: style::THIN,
            end: style::THIN,
        }),
        (ThreadView::End | ThreadView::Oblique, false) => None,
    }
}

/// A view's derived thread representation, one set of primitives per tapped
/// bore in the projection's thread table.
pub(crate) fn thread_marks(placement: &Placement, projection: &Projection) -> Vec<Primitive> {
    let mut primitives = Vec::new();
    for row in &projection.threads {
        if !row_allowed(placement, projection, row) {
            continue;
        }
        let Some(axis) = normalised(row.axis) else {
            continue;
        };
        let Some(view) = classify(axis, projection.frame.dir) else {
            continue;
        };
        let mouth = match view {
            ThreadView::Oblique => visible_mouth(projection, row, axis, placement.frame.n),
            ThreadView::Side | ThreadView::End => None,
        };
        let visible = match view {
            ThreadView::Side => side_visible(projection, row),
            ThreadView::End => rims(projection, row, axis).any(|rim| rim.visible),
            ThreadView::Oblique => mouth.is_some(),
        };
        let Some(look) = thread_style(view, visible, placement.options) else {
            continue;
        };
        let pen = Pen {
            pick: format!("v:{}", placement.id),
        };
        match view {
            ThreadView::Side => side_marks(&pen, placement, row, axis, look, &mut primitives),
            ThreadView::End => end_marks(&pen, placement, row, look, &mut primitives),
            ThreadView::Oblique => primitives.extend(
                mouth.and_then(|centre| mouth_mark(&pen, placement, row, axis, centre, look)),
            ),
        }
    }
    primitives
}

struct Pen {
    pick: String,
}

impl Pen {
    fn style(&self, id: u32) -> Style {
        Style::new(id, style::layer(id)).with_pick(Some(self.pick.clone()))
    }
}

/// The view's body and instance filters, applied to the bore face's body.
fn row_allowed(placement: &Placement, projection: &Projection, row: &ThreadRow) -> bool {
    let Some(face) = projection.faces.get(row.face as usize) else {
        return false;
    };
    let Some(body) = projection.bodies.get(face.body as usize) else {
        return false;
    };
    if let Some(bodies) = &placement.bodies {
        let named = projection
            .body_id(body)
            .is_some_and(|id| bodies.iter().any(|wanted| wanted == id));
        if !named {
            return false;
        }
    }
    if let Some(instances) = &placement.instances {
        let named = projection
            .body_instance_path(body)
            .is_some_and(|path| instances.iter().any(|wanted| wanted == path));
        if !named {
            return false;
        }
    }
    true
}

/// End when the axis is along the view normal, side when it is across it, else
/// oblique. `None` only for a degenerate view direction.
fn classify(axis: [f64; 3], dir: [f64; 3]) -> Option<ThreadView> {
    let dir = normalised(dir)?;
    let along = dot(axis, dir).abs();
    Some(if along >= 1.0 - 1e-6 {
        ThreadView::End
    } else if along <= 1e-6 {
        ThreadView::Side
    } else {
        ThreadView::Oblique
    })
}

/// Whether the bore is in front in a side view: one of its silhouette pieces is
/// visible, or a section cut passes through it (the cut opens the bore to the
/// viewer even though the cut table carries no silhouette for the cut edge).
fn side_visible(projection: &Projection, row: &ThreadRow) -> bool {
    let silhouette = projection.segments.iter().any(|segment| {
        segment.source_kind == 1 && segment.source == row.face && segment.class & 1 != 0
    });
    silhouette
        || projection.regions.iter().any(|region| {
            region
                .loops
                .iter()
                .any(|loop_| loop_.curves.iter().any(|curve| curve.face == row.face))
        })
}

/// A drawn piece of a circle where a bore begins or ends.
#[derive(Clone, Copy)]
struct Rim {
    /// The distance from the thread start along the axis.
    along: f64,
    visible: bool,
}

/// The circles of the bore: the minor radius, centred on the axis, on the bore's
/// own body, because a pattern can line up equal parts. One visible rim is enough
/// to open an end view: either end counts, so a through bore seen from the far
/// side still reads as open, while a blind bore seen from its closed end has none.
fn rims<'a>(
    projection: &'a Projection,
    row: &'a ThreadRow,
    axis: [f64; 3],
) -> impl Iterator<Item = Rim> + 'a {
    let tolerance = 1e-6 * row.minor.max(1.0);
    let body = projection
        .faces
        .get(row.face as usize)
        .map(|face| face.body);
    projection.segments.iter().filter_map(move |segment| {
        if segment.source_kind != 0 {
            return None;
        }
        let edge = projection.edges.get(segment.source as usize)?;
        if Some(edge.body) != body {
            return None;
        }
        let EdgeGeom::Circle {
            center,
            radius,
            axis: circle_axis,
            ..
        } = &edge.geom
        else {
            return None;
        };
        if (radius - row.minor).abs() > tolerance
            || dot(normalised(*circle_axis)?, axis).abs() < 1.0 - 1e-6
        {
            return None;
        }
        // The circle's centre must sit on the thread's axis line.
        let offset = sub3(*center, row.center);
        let along = dot(offset, axis);
        (length3(sub3(offset, scale3(axis, along))) <= tolerance).then_some(Rim {
            along,
            visible: segment.class & 1 != 0,
        })
    })
}

/// The centre of the rim where the thread opens toward the viewer, when it is
/// visible: the nearest one the run reaches. A through run is as long as the
/// part's extent, so on a stepped part the rim lies inside it. The rim at the
/// run's far end is no opening: it is a blind bore's floor or the other mouth,
/// seen through the bore.
fn visible_mouth(
    projection: &Projection,
    row: &ThreadRow,
    axis: [f64; 3],
    toward_viewer: [f64; 3],
) -> Option<[f64; 3]> {
    let slack = 1e-3 * row.minor;
    // The distance from the run's end on the viewer's side, going away from them.
    let from_front = |rim: &Rim| {
        if dot(axis, toward_viewer) < 0.0 {
            rim.along
        } else {
            row.length - rim.along
        }
    };
    let mut rims: Vec<Rim> = rims(projection, row, axis).collect();
    rims.sort_by(|a, b| from_front(a).total_cmp(&from_front(b)));
    // Every bore has two rims, so behind an odd number of them the viewer looks
    // out of a bore and not into one. A tapped hole in the near wall of a bracket
    // passes for a whole bore and leaves the far wall's own mouth.
    let opens = |rim: &Rim| {
        let mut ahead: Vec<Rim> = rims
            .iter()
            .copied()
            .take_while(|other| from_front(other) < from_front(rim) - slack)
            .collect();
        let seen = ahead.iter().any(|other| other.visible);
        // A rim may be drawn in several pieces.
        ahead.dedup_by(|a, b| (a.along - b.along).abs() <= slack);
        !seen || ahead.len() % 2 == 0
    };
    rims.iter()
        .filter(|rim| rim.visible && (-slack..row.length - slack).contains(&from_front(rim)))
        .find(|rim| opens(rim))
        .map(|rim| add3(row.center, scale3(axis, rim.along)))
}

/// Two lines at the major diameter along the tapped run, and the thread end
/// across the bore.
fn side_marks(
    pen: &Pen,
    placement: &Placement,
    row: &ThreadRow,
    axis: [f64; 3],
    look: ThreadStyle,
    out: &mut Vec<Primitive>,
) {
    let tip = [
        row.center[0] + axis[0] * row.length,
        row.center[1] + axis[1] * row.length,
        row.center[2] + axis[2] * row.length,
    ];
    let start = placement.model_to_sheet(project(placement.frame, row.center));
    let end = placement.model_to_sheet(project(placement.frame, tip));
    let Some(along) = unit2([end[0] - start[0], end[1] - start[1]]) else {
        return;
    };
    let across = [-along[1], along[0]];
    let reach = row.major * placement.scale;
    let shifted = |point: [f64; 2], sign: f64| {
        [
            point[0] + across[0] * reach * sign,
            point[1] + across[1] * reach * sign,
        ]
    };
    for sign in [-1.0, 1.0] {
        out.push(Primitive::Line {
            a: shifted(start, sign),
            b: shifted(end, sign),
            style: pen.style(look.major),
        });
    }
    out.push(Primitive::Line {
        a: shifted(end, -1.0),
        b: shifted(end, 1.0),
        style: pen.style(look.end),
    });
}

/// The major diameter seen along the bore: a three-quarter arc with the open
/// quarter in the upper right of the sheet.
fn end_marks(
    pen: &Pen,
    placement: &Placement,
    row: &ThreadRow,
    look: ThreadStyle,
    out: &mut Vec<Primitive>,
) {
    out.push(Primitive::Arc {
        centre: placement.model_to_sheet(project(placement.frame, row.center)),
        radius: row.major * placement.scale,
        start_angle: FRAC_PI_2,
        end_angle: TAU,
        ccw: true,
        style: pen.style(look.major),
    });
}

/// The major diameter on a mouth seen obliquely: the end view's three-quarter
/// arc drawn in the thread's own plane, so it appears as an ellipse arc. The open
/// quarter lies between the plane's directions nearest sheet right and sheet up,
/// which turns into the end view's as the view swings onto the axis.
fn mouth_mark(
    pen: &Pen,
    placement: &Placement,
    row: &ThreadRow,
    axis: [f64; 3],
    centre: [f64; 3],
    look: ThreadStyle,
) -> Option<Primitive> {
    let frame = placement.frame;
    // The axis turned toward the viewer, so counter-clockwise about it is
    // counter-clockwise on the sheet.
    let lean = dot(axis, frame.n);
    let facing = scale3(axis, lean.signum());
    // The one diameter parallel to the sheet keeps its length: the ellipse's long
    // axis. The one across it is foreshortened by the lean.
    let long = normalised(cross(frame.n, facing))?;
    let short = cross(facing, long);
    let right = normalised(sub3(frame.x, scale3(axis, dot(frame.x, axis))))?;
    let open = dot(right, short).atan2(dot(right, long));
    let on_sheet = project(frame, long);
    let radius = row.major * placement.scale;
    Some(Primitive::EllipseArc {
        centre: placement.model_to_sheet(project(frame, centre)),
        a: radius,
        b: radius * lean.abs(),
        rotation: on_sheet[1].atan2(on_sheet[0]),
        start_angle: open + FRAC_PI_2,
        end_angle: open + TAU,
        style: pen.style(look.major),
    })
}

fn unit2(vector: [f64; 2]) -> Option<[f64; 2]> {
    let length = (vector[0] * vector[0] + vector[1] * vector[1]).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some([vector[0] / length, vector[1] / length])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::features::{HlrAlgo, NamedView, SourceKind, SourceRef, TangentEdges};
    use crate::frames::ViewFrame;
    use crate::projection::{
        Body, Curve2d, EdgeRow, FaceRow, Frame, Region, RegionCurve, RegionLoop, Segment,
        SurfaceFacts,
    };

    fn options(hidden_lines: bool) -> LineOptions {
        LineOptions {
            hidden_lines,
            tangent_edges: TangentEdges::Hidden,
        }
    }

    /// A front view (normal +Z, x +X, y +Y) at (100, 100), one sheet mm per
    /// model unit, model origin on the view centre.
    fn placement(hidden_lines: bool) -> Placement {
        Placement {
            id: "v1".to_string(),
            projection_view: "v1".to_string(),
            sheet: "s1".to_string(),
            source: SourceRef {
                doc_id: "part-demo".to_string(),
                kind: SourceKind::Part,
            },
            frame: ViewFrame::named(NamedView::Front),
            at: [100.0, 100.0],
            scale: 1.0,
            box_centre: [0.0, 0.0],
            box_size: [10.0, 10.0],
            origin_on_sheet: [100.0, 100.0],
            options: options(hidden_lines),
            algo: HlrAlgo::Exact,
            bodies: None,
            instances: None,
        }
    }

    fn segment(class: u8, source_kind: u8, source: u32) -> Segment {
        Segment {
            class,
            source_kind,
            source,
            curve: Curve2d::Line {
                p0: [0.0, 0.0],
                p1: [1.0, 0.0],
            },
        }
    }

    /// The bore's minor circle at the thread start, on the +Z axis.
    fn bore_circle() -> EdgeRow {
        EdgeRow {
            body: 0,
            query: 1,
            geom: EdgeGeom::Circle {
                center: [10.0, 0.0, 0.0],
                radius: 2.5,
                axis: [0.0, 0.0, 1.0],
                x_axis: [1.0, 0.0, 0.0],
                angle_start: 0.0,
                angle_end: TAU,
            },
        }
    }

    fn row(axis: [f64; 3]) -> ThreadRow {
        ThreadRow {
            face: 0,
            center: [10.0, 0.0, 0.0],
            axis,
            length: 8.0,
            minor: 2.5,
            major: 3.0,
        }
    }

    fn projection(
        segments: Vec<Segment>,
        edges: Vec<EdgeRow>,
        regions: Vec<Region>,
        axis: [f64; 3],
    ) -> Projection {
        Projection {
            version: crate::projection::DVP_VERSION,
            unit_to_mm: 1.0,
            frame: Frame {
                origin: [0.0, 0.0, 0.0],
                dir: [0.0, 0.0, -1.0],
                x_dir: [1.0, 0.0, 0.0],
            },
            strings: vec!["body".to_string(), "?bore".to_string()],
            bodies: vec![Body {
                id: 0,
                instance_path: None,
            }],
            edges,
            vertices: Vec::new(),
            faces: vec![FaceRow {
                body: 0,
                query: 1,
                facts: SurfaceFacts::Cylinder {
                    origin: [10.0, 0.0, 0.0],
                    axis,
                    radius: 2.5,
                },
            }],
            segments,
            regions,
            threads: vec![row(axis)],
            hlr_ms: 0.0,
        }
    }

    const ACROSS: [f64; 3] = [0.0, 1.0, 0.0];
    const ALONG: [f64; 3] = [0.0, 0.0, 1.0];

    fn style_ids(primitives: &[Primitive]) -> Vec<u32> {
        primitives
            .iter()
            .map(|primitive| primitive.style().id)
            .collect()
    }

    fn length(primitive: &Primitive) -> f64 {
        match primitive {
            Primitive::Line { a, b, .. } => ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt(),
            other => panic!("not a line: {other:?}"),
        }
    }

    #[test]
    fn a_side_view_with_the_bore_in_front_draws_thin_major_lines_and_a_thick_end() {
        let projection = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        let out = thread_marks(&placement(true), &projection);
        assert_eq!(
            style_ids(&out),
            vec![style::THIN, style::THIN, style::VISIBLE]
        );
        // Two lines of the tapped length, one each side of the axis at the
        // major radius, and the end line across them at the run's far end.
        assert!((length(&out[0]) - 8.0).abs() < 1e-9);
        assert!((length(&out[1]) - 8.0).abs() < 1e-9);
        // The run is vertical from the start (110, 100) to (110, 108); the
        // major lines sit at 107 and 113, in either order.
        let xs: Vec<f64> = out[..2]
            .iter()
            .map(|primitive| match primitive {
                Primitive::Line { a, b, .. } => {
                    assert!((a[0] - b[0]).abs() < 1e-9, "parallel to the axis");
                    assert!((a[1].min(b[1]) - 100.0).abs() < 1e-9);
                    assert!((a[1].max(b[1]) - 108.0).abs() < 1e-9);
                    a[0]
                }
                other => panic!("a line expected, got {other:?}"),
            })
            .collect();
        assert!((xs[0].min(xs[1]) - 107.0).abs() < 1e-9, "{xs:?}");
        assert!((xs[0].max(xs[1]) - 113.0).abs() < 1e-9, "{xs:?}");
        // The end line spans major to major at the run's far end.
        assert!((length(&out[2]) - 6.0).abs() < 1e-9);
        let Primitive::Line { a, b, .. } = &out[2] else {
            panic!("end line expected");
        };
        assert!((a[1] - 108.0).abs() < 1e-9 && (b[1] - 108.0).abs() < 1e-9);
    }

    #[test]
    fn every_thread_primitive_picks_the_view() {
        let projection = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        let out = thread_marks(&placement(true), &projection);
        assert!(!out.is_empty());
        for primitive in &out {
            assert_eq!(primitive.style().pick.as_deref(), Some("v:v1"));
        }
    }

    #[test]
    fn a_side_view_with_the_bore_hidden_is_all_hidden_lines_or_nothing() {
        let hidden = vec![segment(0x10, 1, 0)];
        let on = thread_marks(
            &placement(true),
            &projection(hidden.clone(), Vec::new(), Vec::new(), ACROSS),
        );
        assert_eq!(style_ids(&on), vec![style::HIDDEN; 3]);
        let off = thread_marks(
            &placement(false),
            &projection(hidden, Vec::new(), Vec::new(), ACROSS),
        );
        assert!(off.is_empty());
    }

    #[test]
    fn a_section_cut_through_the_bore_puts_it_in_front() {
        let region = Region {
            body: 0,
            loops: vec![RegionLoop {
                outer: true,
                curves: vec![RegionCurve {
                    curve: Curve2d::Line {
                        p0: [0.0, 0.0],
                        p1: [1.0, 0.0],
                    },
                    face: 0,
                }],
            }],
        };
        // No silhouette segment at all: the cut curve alone vouches for it.
        let out = thread_marks(
            &placement(true),
            &projection(Vec::new(), Vec::new(), vec![region], ACROSS),
        );
        assert_eq!(
            style_ids(&out),
            vec![style::THIN, style::THIN, style::VISIBLE]
        );
    }

    #[test]
    fn an_end_view_with_the_entry_visible_draws_a_three_quarter_arc_open_upper_right() {
        let projection = projection(
            vec![segment(0x01, 0, 0)],
            vec![bore_circle()],
            Vec::new(),
            ALONG,
        );
        let out = thread_marks(&placement(true), &projection);
        assert_eq!(out.len(), 1);
        let Primitive::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ccw,
            style,
        } = &out[0]
        else {
            panic!("an arc expected, got {:?}", out[0]);
        };
        assert_eq!(style.id, style::THIN);
        assert!(*ccw);
        assert!((radius - 3.0).abs() < 1e-9);
        assert!((centre[0] - 110.0).abs() < 1e-9 && (centre[1] - 100.0).abs() < 1e-9);
        // From 90 degrees round to 360: the open quarter is 0..90, upper right.
        assert!((start_angle - FRAC_PI_2).abs() < 1e-12);
        assert!((end_angle - TAU).abs() < 1e-12);
    }

    #[test]
    fn an_end_view_with_the_entry_hidden_draws_nothing() {
        let projection = projection(
            vec![segment(0x00, 0, 0)],
            vec![bore_circle()],
            Vec::new(),
            ALONG,
        );
        assert!(thread_marks(&placement(true), &projection).is_empty());
    }

    #[test]
    fn a_visible_circle_that_is_not_the_bore_does_not_open_the_end_view() {
        let mut other = bore_circle();
        if let EdgeGeom::Circle { radius, .. } = &mut other.geom {
            *radius = 6.0;
        }
        let wide = projection(vec![segment(0x01, 0, 0)], vec![other], Vec::new(), ALONG);
        assert!(thread_marks(&placement(true), &wide).is_empty());

        let mut off_axis = bore_circle();
        if let EdgeGeom::Circle { center, .. } = &mut off_axis.geom {
            center[0] += 5.0;
        }
        let aside = projection(vec![segment(0x01, 0, 0)], vec![off_axis], Vec::new(), ALONG);
        assert!(thread_marks(&placement(true), &aside).is_empty());
    }

    /// The bore leaning in the y-z plane of the front view, with a rim at the
    /// given distance along the run.
    fn leaning(class: u8, along: f64, axis: [f64; 3]) -> Projection {
        let mut rim = bore_circle();
        if let EdgeGeom::Circle {
            center,
            axis: rim_axis,
            ..
        } = &mut rim.geom
        {
            *center = add3(*center, scale3(axis, along));
            *rim_axis = axis;
        }
        projection(vec![segment(class, 0, 0)], vec![rim], Vec::new(), axis)
    }

    const AWAY: [f64; 3] = [0.0, 0.6, -0.8];
    const TOWARD: [f64; 3] = [0.0, 0.6, 0.8];

    /// Points of an ellipse arc, at its ends and between.
    fn arc_points(primitive: &Primitive, steps: usize) -> Vec<[f64; 2]> {
        let Primitive::EllipseArc {
            centre,
            a,
            b,
            rotation,
            start_angle,
            end_angle,
            ..
        } = primitive
        else {
            panic!("an ellipse arc expected, got {primitive:?}");
        };
        (0..=steps)
            .map(|step| {
                let t = start_angle + (end_angle - start_angle) * step as f64 / steps as f64;
                crate::layout::ellipse_point(*centre, *a, *b, *rotation, t)
            })
            .collect()
    }

    #[test]
    fn an_oblique_view_draws_one_ellipse_arc_on_the_visible_mouth() {
        let out = thread_marks(&placement(true), &leaning(0x01, 0.0, AWAY));
        assert_eq!(style_ids(&out), vec![style::THIN]);
        assert_eq!(out[0].style().pick.as_deref(), Some("v:v1"));
        // The mouth leans about the sheet's x axis: 3 across, 3 * 0.8 up. The arc
        // runs from straight up, round the left and the bottom, to the right.
        let points = arc_points(&out[0], 3);
        for (got, want) in points.iter().zip([
            [110.0, 102.4],
            [107.0, 100.0],
            [110.0, 97.6],
            [113.0, 100.0],
        ]) {
            assert!(
                (got[0] - want[0]).abs() < 1e-9 && (got[1] - want[1]).abs() < 1e-9,
                "{points:?}"
            );
        }
    }

    #[test]
    fn an_oblique_arc_lies_on_the_projected_major_circle_with_the_open_quarter_upper_right() {
        // An isometric view of a bore along each model axis, either way round.
        let mut iso = placement(true);
        iso.frame = ViewFrame::named(NamedView::Iso);
        iso.scale = 2.0;
        for axis in [
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            [-1.0, 0.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0, -1.0],
        ] {
            let mouth = if axis.iter().sum::<f64>() < 0.0 {
                0.0
            } else {
                8.0
            };
            let mut projection = leaning(0x01, mouth, axis);
            projection.frame = iso.frame.request_frame();
            let out = thread_marks(&iso, &projection);
            assert_eq!(out.len(), 1, "{axis:?}");
            let centre3 = add3([10.0, 0.0, 0.0], scale3(axis, mouth));
            let centre = iso.model_to_sheet(project(iso.frame, centre3));
            let unit = |v: [f64; 3]| normalised(sub3(v, scale3(axis, dot(v, axis)))).unwrap();
            let right = unit(iso.frame.x);
            let toward = scale3(axis, dot(axis, iso.frame.n).signum());
            let up = cross(toward, right);
            assert!(dot(up, iso.frame.y) > 0.0, "{axis:?}");
            for (step, got) in arc_points(&out[0], 12).iter().enumerate() {
                let t = FRAC_PI_2 + 1.5 * std::f64::consts::PI * step as f64 / 12.0;
                let on_circle = add3(scale3(right, 3.0 * t.cos()), scale3(up, 3.0 * t.sin()));
                let offset = project(iso.frame, on_circle);
                for i in 0..2 {
                    assert!(
                        (got[i] - centre[i] - 2.0 * offset[i]).abs() < 1e-9,
                        "{axis:?} at {step}"
                    );
                }
            }
        }
    }

    #[test]
    fn an_oblique_view_draws_nothing_on_a_mouth_that_is_hidden_or_faces_away() {
        // The rim is behind the part.
        assert!(thread_marks(&placement(true), &leaning(0x00, 0.0, AWAY)).is_empty());
        // The floor of a blind bore, seen down through its mouth.
        assert!(thread_marks(&placement(true), &leaning(0x01, 8.0, AWAY)).is_empty());
        // The entry of a bore that comes toward the viewer.
        assert!(thread_marks(&placement(true), &leaning(0x01, 0.0, TOWARD)).is_empty());
        // The run stops short of the far face, so that rim is a plain bore.
        assert!(thread_marks(&placement(true), &leaning(0x01, 12.0, TOWARD)).is_empty());
    }

    #[test]
    fn an_oblique_view_finds_a_mouth_that_lies_inside_the_run() {
        // The run spans the part's extent; a step ends the bore 3 along it. The
        // other mouth is visible through the bore and stays bare.
        for (axis, far) in [(AWAY, 8.0), (TOWARD, 0.0)] {
            let mut stepped = leaning(0x01, far, axis);
            let near = leaning(0x01, 3.0, axis);
            stepped.edges.extend(near.edges);
            stepped.segments.push(segment(0x01, 0, 1));
            let out = thread_marks(&placement(true), &stepped);
            let [Primitive::EllipseArc { centre, .. }] = out.as_slice() else {
                panic!("one ellipse arc expected, got {out:?}");
            };
            assert!(
                (centre[0] - 110.0).abs() < 1e-9 && (centre[1] - 101.8).abs() < 1e-9,
                "{centre:?}"
            );
        }
    }

    #[test]
    fn an_oblique_view_ignores_the_rim_of_another_part_on_the_same_axis() {
        let mut lined_up = leaning(0x01, 0.0, AWAY);
        let mut front = leaning(0x01, -30.0, AWAY);
        front.edges[0].body = 1;
        lined_up.edges.extend(front.edges);
        lined_up.segments.push(segment(0x01, 0, 1));
        let out = thread_marks(&placement(true), &lined_up);
        assert_eq!(out.len(), 1, "the rear part keeps its arc: {out:?}");
    }

    /// The leaning bore with rims at several distances along the run.
    fn rimmed(rims: &[(u8, f64)], axis: [f64; 3]) -> Projection {
        let mut projection = leaning(rims[0].0, rims[0].1, axis);
        for (index, (class, along)) in rims.iter().enumerate().skip(1) {
            projection.edges.extend(leaning(*class, *along, axis).edges);
            projection.segments.push(segment(*class, 0, index as u32));
        }
        projection
    }

    #[test]
    fn an_oblique_view_draws_the_far_wall_of_a_bracket_tapped_in_both_walls() {
        // Two holes on one axis in one body: the near wall's rims, one of them
        // hidden and drawn in two pieces, lie ahead of the far wall's run.
        let near = [(0x01, -40.0), (0x00, -32.0), (0x00, -32.0)];
        let mut bracket = rimmed(&[&near[..], &[(0x01, 0.0), (0x00, 8.0)]].concat(), AWAY);
        let out = thread_marks(&placement(true), &bracket);
        let [Primitive::EllipseArc { centre, .. }] = out.as_slice() else {
            panic!("one ellipse arc expected, got {out:?}");
        };
        assert!((centre[1] - 100.0).abs() < 1e-9, "{centre:?}");
        // Out of sight behind the near wall it has none.
        bracket.segments[3].class = 0x00;
        assert!(thread_marks(&placement(true), &bracket).is_empty());
    }

    #[test]
    fn an_oblique_view_from_the_untapped_end_leaves_the_far_mouth_bare() {
        // The run starts above a step at 3 and stops at 8 of a bore that leaves
        // at 20: the step's rim shows only through the plain end.
        let plain_end = rimmed(&[(0x01, 20.0), (0x01, 3.0)], TOWARD);
        assert!(thread_marks(&placement(true), &plain_end).is_empty());
    }

    #[test]
    fn an_oblique_view_from_the_far_side_draws_the_thread_where_a_through_run_leaves() {
        let out = thread_marks(&placement(true), &leaning(0x01, 8.0, TOWARD));
        assert_eq!(out.len(), 1);
        let Primitive::EllipseArc { centre, .. } = &out[0] else {
            panic!("an ellipse arc expected, got {:?}", out[0]);
        };
        assert!((centre[0] - 110.0).abs() < 1e-9 && (centre[1] - 104.8).abs() < 1e-9);
    }

    #[test]
    fn the_bodies_and_instances_filters_hide_a_thread_on_a_filtered_out_body() {
        let projection = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        let mut shown = placement(true);
        shown.bodies = Some(vec!["body".to_string()]);
        assert_eq!(thread_marks(&shown, &projection).len(), 3);

        let mut filtered = placement(true);
        filtered.bodies = Some(vec!["another".to_string()]);
        assert!(thread_marks(&filtered, &projection).is_empty());

        // The part source has no instance path, so an instance filter excludes it.
        let mut instanced = placement(true);
        instanced.instances = Some(vec!["inst".to_string()]);
        assert!(thread_marks(&instanced, &projection).is_empty());
    }

    #[test]
    fn a_projection_without_threads_draws_nothing() {
        let mut bare = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        bare.threads.clear();
        assert!(thread_marks(&placement(true), &bare).is_empty());
    }

    #[test]
    fn the_style_table_pins_every_row() {
        let on = options(true);
        let off = options(false);
        let rows = |major, end| Some(ThreadStyle { major, end });

        assert_eq!(
            thread_style(ThreadView::Side, true, on),
            rows(style::THIN, style::VISIBLE)
        );
        assert_eq!(
            thread_style(ThreadView::Side, true, off),
            rows(style::THIN, style::VISIBLE)
        );
        assert_eq!(
            thread_style(ThreadView::Side, false, on),
            rows(style::HIDDEN, style::HIDDEN)
        );
        assert_eq!(thread_style(ThreadView::Side, false, off), None);
        assert_eq!(
            thread_style(ThreadView::End, true, on),
            rows(style::THIN, style::THIN)
        );
        assert_eq!(thread_style(ThreadView::End, false, on), None);
        assert_eq!(
            thread_style(ThreadView::Oblique, true, on),
            rows(style::THIN, style::THIN)
        );
        assert_eq!(thread_style(ThreadView::Oblique, false, on), None);
    }
}

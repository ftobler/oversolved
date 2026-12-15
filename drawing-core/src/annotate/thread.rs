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
//! Internal threads only: the thread table has no external entries. Drawn
//! through a view whose normal is along the bore (an end view) or across it (a
//! side view); an oblique view draws nothing.

use std::f64::consts::{FRAC_PI_2, TAU};

use export_2d::{Primitive, Style};

use crate::doc::features::Standard;
use crate::layout::Placement;
use crate::projection::{EdgeGeom, Projection, ThreadRow};
use crate::style::{self, LineOptions};

use super::anchor::project;

/// How the bore axis meets the view.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ThreadView {
    /// The axis is parallel to the view normal: the bore is a circle.
    End,
    /// The axis lies in the view plane: the bore is a pair of parallel lines.
    Side,
}

/// The styles one thread's parts draw in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ThreadStyle {
    /// The major diameter: two lines in a side view, an arc or circle in an end
    /// view.
    pub major: u32,
    /// The thread end across the bore, a side-view part only.
    pub end: u32,
}

/// What a view draws for one thread, or `None` for nothing. One table so a
/// single test pins every row, the way `segment_style` is pinned.
///
/// ISO 6410-1 draws the major diameter thin and the thread end thick; the end
/// view shows a three-quarter thin arc when the bore is visible and nothing
/// when it is hidden. Where the bore is hidden in a side view the whole
/// representation is hidden lines, and absent when hidden lines are off.
///
/// ASME Y14.6 simplified draws the major diameter and the thread end as hidden
/// lines in a side view, sectioned or not, and a hidden circle in an end view.
pub(crate) fn thread_style(
    standard: Standard,
    view: ThreadView,
    bore_visible: bool,
    options: LineOptions,
) -> Option<ThreadStyle> {
    match (standard, view, bore_visible) {
        (Standard::Iso, ThreadView::Side, true) => Some(ThreadStyle {
            major: style::THIN,
            end: style::VISIBLE,
        }),
        (Standard::Iso, ThreadView::Side, false) | (Standard::Ansi, ThreadView::Side, false) => {
            options.hidden_lines.then_some(ThreadStyle {
                major: style::HIDDEN,
                end: style::HIDDEN,
            })
        }
        (Standard::Iso, ThreadView::End, true) => Some(ThreadStyle {
            major: style::THIN,
            end: style::THIN,
        }),
        (Standard::Ansi, ThreadView::Side, true) | (Standard::Ansi, ThreadView::End, true) => {
            Some(ThreadStyle {
                major: style::HIDDEN,
                end: style::HIDDEN,
            })
        }
        (_, ThreadView::End, false) => None,
    }
}

/// A view's derived thread representation, one set of primitives per tapped
/// bore in the projection's thread table.
pub(crate) fn thread_marks(
    placement: &Placement,
    projection: &Projection,
    standard: Standard,
) -> Vec<Primitive> {
    let mut primitives = Vec::new();
    for row in &projection.threads {
        if !row_allowed(placement, projection, row) {
            continue;
        }
        let Some(axis) = unit3(row.axis) else {
            continue;
        };
        let Some(view) = classify(axis, projection.frame.dir) else {
            continue;
        };
        let visible = match view {
            ThreadView::Side => side_visible(projection, row),
            ThreadView::End => end_visible(projection, row, axis),
        };
        let Some(look) = thread_style(standard, view, visible, placement.options) else {
            continue;
        };
        let pen = Pen {
            pick: format!("v:{}", placement.id),
        };
        match view {
            ThreadView::Side => side_marks(&pen, placement, row, axis, look, &mut primitives),
            ThreadView::End => end_marks(&pen, placement, row, standard, look, &mut primitives),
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

/// End when the axis is along the view normal, side when it is across it, and
/// `None` for an oblique view, which draws nothing.
fn classify(axis: [f64; 3], dir: [f64; 3]) -> Option<ThreadView> {
    let dir = unit3(dir)?;
    let along = (axis[0] * dir[0] + axis[1] * dir[1] + axis[2] * dir[2]).abs();
    if along >= 1.0 - 1e-6 {
        Some(ThreadView::End)
    } else if along <= 1e-6 {
        Some(ThreadView::Side)
    } else {
        None
    }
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

/// Whether the bore opening is in front in an end view: a visible edge piece
/// lies on one of the bore's circles (the minor radius, centred on the axis).
/// Either end counts, so a through bore seen from the far side still reads as
/// open; a blind bore seen from its closed end has no visible circle.
fn end_visible(projection: &Projection, row: &ThreadRow, axis: [f64; 3]) -> bool {
    let tolerance = 1e-6 * row.minor.max(1.0);
    projection.segments.iter().any(|segment| {
        if segment.source_kind != 0 || segment.class & 1 == 0 {
            return false;
        }
        let Some(edge) = projection.edges.get(segment.source as usize) else {
            return false;
        };
        let EdgeGeom::Circle {
            center,
            radius,
            axis: circle_axis,
            ..
        } = &edge.geom
        else {
            return false;
        };
        if (radius - row.minor).abs() > tolerance {
            return false;
        }
        let Some(circle_axis) = unit3(*circle_axis) else {
            return false;
        };
        let aligned =
            circle_axis[0] * axis[0] + circle_axis[1] * axis[1] + circle_axis[2] * axis[2];
        if aligned.abs() < 1.0 - 1e-6 {
            return false;
        }
        // The circle's centre must sit on the thread's axis line.
        let offset = [
            center[0] - row.center[0],
            center[1] - row.center[1],
            center[2] - row.center[2],
        ];
        let along = offset[0] * axis[0] + offset[1] * axis[1] + offset[2] * axis[2];
        let off_axis = [
            offset[0] - axis[0] * along,
            offset[1] - axis[1] * along,
            offset[2] - axis[2] * along,
        ];
        (off_axis[0].powi(2) + off_axis[1].powi(2) + off_axis[2].powi(2)).sqrt() <= tolerance
    })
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

/// The major diameter seen along the bore: ISO's three-quarter arc with the
/// open quarter in the upper right of the sheet, or ANSI's full hidden circle.
fn end_marks(
    pen: &Pen,
    placement: &Placement,
    row: &ThreadRow,
    standard: Standard,
    look: ThreadStyle,
    out: &mut Vec<Primitive>,
) {
    let centre = placement.model_to_sheet(project(placement.frame, row.center));
    let radius = row.major * placement.scale;
    match standard {
        Standard::Iso => out.push(Primitive::Arc {
            centre,
            radius,
            start_angle: FRAC_PI_2,
            end_angle: TAU,
            ccw: true,
            style: pen.style(look.major),
        }),
        Standard::Ansi => out.push(Primitive::Circle {
            centre,
            radius,
            style: pen.style(look.major),
        }),
    }
}

fn unit3(vector: [f64; 3]) -> Option<[f64; 3]> {
    let length = (vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some([vector[0] / length, vector[1] / length, vector[2] / length])
    }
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
    fn an_iso_side_view_with_the_bore_in_front_draws_thin_major_lines_and_a_thick_end() {
        let projection = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        let out = thread_marks(&placement(true), &projection, Standard::Iso);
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
        let out = thread_marks(&placement(true), &projection, Standard::Iso);
        assert!(!out.is_empty());
        for primitive in &out {
            assert_eq!(primitive.style().pick.as_deref(), Some("v:v1"));
        }
    }

    #[test]
    fn an_iso_side_view_with_the_bore_hidden_is_all_hidden_lines_or_nothing() {
        let hidden = vec![segment(0x10, 1, 0)];
        let on = thread_marks(
            &placement(true),
            &projection(hidden.clone(), Vec::new(), Vec::new(), ACROSS),
            Standard::Iso,
        );
        assert_eq!(style_ids(&on), vec![style::HIDDEN; 3]);
        let off = thread_marks(
            &placement(false),
            &projection(hidden, Vec::new(), Vec::new(), ACROSS),
            Standard::Iso,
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
            Standard::Iso,
        );
        assert_eq!(
            style_ids(&out),
            vec![style::THIN, style::THIN, style::VISIBLE]
        );
    }

    #[test]
    fn an_iso_end_view_with_the_entry_visible_draws_a_three_quarter_arc_open_upper_right() {
        let projection = projection(
            vec![segment(0x01, 0, 0)],
            vec![bore_circle()],
            Vec::new(),
            ALONG,
        );
        let out = thread_marks(&placement(true), &projection, Standard::Iso);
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
    fn an_iso_end_view_with_the_entry_hidden_draws_nothing() {
        let projection = projection(
            vec![segment(0x00, 0, 0)],
            vec![bore_circle()],
            Vec::new(),
            ALONG,
        );
        assert!(thread_marks(&placement(true), &projection, Standard::Iso).is_empty());
    }

    #[test]
    fn a_visible_circle_that_is_not_the_bore_does_not_open_the_end_view() {
        let mut other = bore_circle();
        if let EdgeGeom::Circle { radius, .. } = &mut other.geom {
            *radius = 6.0;
        }
        let wide = projection(vec![segment(0x01, 0, 0)], vec![other], Vec::new(), ALONG);
        assert!(thread_marks(&placement(true), &wide, Standard::Iso).is_empty());

        let mut off_axis = bore_circle();
        if let EdgeGeom::Circle { center, .. } = &mut off_axis.geom {
            center[0] += 5.0;
        }
        let aside = projection(vec![segment(0x01, 0, 0)], vec![off_axis], Vec::new(), ALONG);
        assert!(thread_marks(&placement(true), &aside, Standard::Iso).is_empty());
    }

    #[test]
    fn ansi_draws_the_major_diameter_as_hidden_lines_and_a_hidden_circle() {
        let side = thread_marks(
            &placement(true),
            &projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS),
            Standard::Ansi,
        );
        assert_eq!(style_ids(&side), vec![style::HIDDEN; 3]);

        let end = thread_marks(
            &placement(true),
            &projection(
                vec![segment(0x01, 0, 0)],
                vec![bore_circle()],
                Vec::new(),
                ALONG,
            ),
            Standard::Ansi,
        );
        assert_eq!(end.len(), 1);
        let Primitive::Circle { radius, style, .. } = &end[0] else {
            panic!("a circle expected, got {:?}", end[0]);
        };
        assert_eq!(style.id, style::HIDDEN);
        assert!((radius - 3.0).abs() < 1e-9);

        let hidden_off = thread_marks(
            &placement(false),
            &projection(vec![segment(0x10, 1, 0)], Vec::new(), Vec::new(), ACROSS),
            Standard::Ansi,
        );
        assert!(hidden_off.is_empty());
    }

    #[test]
    fn an_oblique_view_draws_nothing() {
        let tilted = [0.0, 0.6, 0.8];
        let projection = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), tilted);
        assert!(thread_marks(&placement(true), &projection, Standard::Iso).is_empty());
    }

    #[test]
    fn the_bodies_and_instances_filters_hide_a_thread_on_a_filtered_out_body() {
        let projection = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        let mut shown = placement(true);
        shown.bodies = Some(vec!["body".to_string()]);
        assert_eq!(thread_marks(&shown, &projection, Standard::Iso).len(), 3);

        let mut filtered = placement(true);
        filtered.bodies = Some(vec!["another".to_string()]);
        assert!(thread_marks(&filtered, &projection, Standard::Iso).is_empty());

        // The part source has no instance path, so an instance filter excludes it.
        let mut instanced = placement(true);
        instanced.instances = Some(vec!["inst".to_string()]);
        assert!(thread_marks(&instanced, &projection, Standard::Iso).is_empty());
    }

    #[test]
    fn a_projection_without_threads_draws_nothing() {
        let mut bare = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        bare.threads.clear();
        assert!(thread_marks(&placement(true), &bare, Standard::Iso).is_empty());
    }

    #[test]
    fn the_style_table_pins_every_row() {
        let on = options(true);
        let off = options(false);
        let table =
            |standard, view, visible, options| thread_style(standard, view, visible, options);
        let rows = |major, end| Some(ThreadStyle { major, end });

        assert_eq!(
            table(Standard::Iso, ThreadView::Side, true, on),
            rows(style::THIN, style::VISIBLE)
        );
        assert_eq!(
            table(Standard::Iso, ThreadView::Side, true, off),
            rows(style::THIN, style::VISIBLE)
        );
        assert_eq!(
            table(Standard::Iso, ThreadView::Side, false, on),
            rows(style::HIDDEN, style::HIDDEN)
        );
        assert_eq!(table(Standard::Iso, ThreadView::Side, false, off), None);
        assert_eq!(
            table(Standard::Iso, ThreadView::End, true, on),
            rows(style::THIN, style::THIN)
        );
        assert_eq!(table(Standard::Iso, ThreadView::End, false, on), None);

        assert_eq!(
            table(Standard::Ansi, ThreadView::Side, true, on),
            rows(style::HIDDEN, style::HIDDEN)
        );
        assert_eq!(
            table(Standard::Ansi, ThreadView::Side, true, off),
            rows(style::HIDDEN, style::HIDDEN)
        );
        assert_eq!(
            table(Standard::Ansi, ThreadView::Side, false, on),
            rows(style::HIDDEN, style::HIDDEN)
        );
        assert_eq!(table(Standard::Ansi, ThreadView::Side, false, off), None);
        assert_eq!(
            table(Standard::Ansi, ThreadView::End, true, on),
            rows(style::HIDDEN, style::HIDDEN)
        );
        assert_eq!(table(Standard::Ansi, ThreadView::End, false, on), None);
    }
}

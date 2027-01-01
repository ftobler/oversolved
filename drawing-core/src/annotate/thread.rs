//! The standard representation of a cosmetic thread in a view.
//!
//! Hidden-line removal draws only real B-rep edges and silhouettes, so a tapped
//! hole shows its bore (the minor diameter) and nothing else. The thread's
//! major diameter and its end are not geometry; they are derived here from the
//! projection's thread table, the way centre marks are derived from circles.
//! Nothing is stored in the drawing document. Every line carries a pick of its
//! own (`h:<view>:<bore face>:<part>`), so it can be hovered and dimensioned
//! (see [`super::thread_anchor`]) without passing for a real edge.
//!
//! Internal threads draw the bore wall (the minor diameter) as the geometry and
//! the major diameter thin; external threads on a shaft draw the shaft outside
//! (the major diameter) as the geometry and the minor diameter thin inside it.
//! A view along the axis draws the thread circle as a three-quarter arc, a view
//! across it as two lines with the thread end, and an oblique view draws the
//! same arc on the visible mouth (a bore) or the visible shaft end.

use std::f64::consts::{FRAC_PI_2, TAU};

use export_2d::{Primitive, Style};

use crate::doc::features::ThreadPart;
use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::projection::{Curve2d, EdgeGeom, Projection, ThreadRow};
use crate::render::PickTarget;
use crate::section_ends::EndsRequest;
use crate::style::{self, LineOptions};

use super::anchor::project;
use super::model::{add3, cross, dot, length3, normalised, projected_direction, scale3, sub3};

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

/// A view's derived thread representation, every line with what its pick means:
/// one set of lines per tapped bore in the projection's thread table. `ends` is
/// where the picture stops, for a section that has ends.
pub(crate) fn thread_marks(
    placement: &Placement,
    projection: &Projection,
    ends: Option<&EndsRequest>,
) -> Vec<(Primitive, PickTarget)> {
    let mut marks = Vec::new();
    for row in &projection.threads {
        if matches!(row.mark, crate::projection::ThreadMark::Knurl { .. }) {
            continue;
        }
        if !row_allowed(placement, projection, row) {
            continue;
        }
        let Some(thread) = SeenThread::new(projection, row, placement.frame) else {
            continue;
        };
        let visible = thread.bore_visible(projection);
        let Some(look) = thread_style(thread.view, visible, placement.options) else {
            continue;
        };
        let Some(face) = projection.faces.get(row.face as usize) else {
            continue;
        };
        let Some(query) = projection.face_query(face) else {
            continue;
        };
        let instance = projection
            .bodies
            .get(face.body as usize)
            .and_then(|body| projection.body_instance_path(body));
        // A section is cut over its whole picture, so its bores are open or not
        // over their whole length; what lies past an end is not there at all.
        let opened = match ends {
            Some(_) => None,
            None => thread.opened(projection),
        };
        let mut pieces: Vec<(ThreadPart, Curve2d, ThreadStyle)> = match opened {
            Some(open) => thread.opened_pieces(&open, placement.options),
            None => thread
                .parts()
                .iter()
                .filter_map(|part| Some((*part, thread.curve(*part)?, look)))
                .collect(),
        };
        if let Some(ends) = ends {
            pieces = pieces
                .into_iter()
                .flat_map(|(part, curve, look)| {
                    ends.clip(&curve, projection.unit_to_mm)
                        .into_iter()
                        .map(move |kept| (part, kept, look))
                })
                .collect();
        }
        for (part, curve, look) in pieces {
            let id = match part {
                ThreadPart::Major | ThreadPart::MajorB => look.major,
                ThreadPart::End => look.end,
            };
            let style = Style::new(id, style::layer(id)).with_pick(Some(thread_pick(
                &placement.id,
                instance,
                query,
                part,
            )));
            let target = PickTarget::Thread {
                view: placement.id.clone(),
                face: query.to_string(),
                part,
                instance: instance.map(str::to_string),
            };
            marks.extend(on_sheet(&curve, placement, style).map(|primitive| (primitive, target)));
        }
    }
    marks
}

/// The pick id of one drawn thread line.
pub(crate) fn thread_pick(
    view: &str,
    instance: Option<&str>,
    face: &str,
    part: ThreadPart,
) -> String {
    let part = part.as_str();
    match instance {
        Some(path) => format!("h:{view}:{path}:{face}:{part}"),
        None => format!("h:{view}:{face}:{part}"),
    }
}

/// One thread as a view sees it: the single source of the lines the view draws,
/// a dimension measures and a leader points at.
pub(super) struct SeenThread<'a> {
    pub(super) row: &'a ThreadRow,
    pub(super) axis: [f64; 3],
    pub(super) view: ThreadView,
    frame: ViewFrame,
    /// The centre of the mouth an oblique view looks into, when it sees one.
    mouth: Option<[f64; 3]>,
}

impl<'a> SeenThread<'a> {
    pub(super) fn new(
        projection: &Projection,
        row: &'a ThreadRow,
        frame: ViewFrame,
    ) -> Option<Self> {
        let axis = normalised(row.axis)?;
        let view = classify(axis, projection.frame.dir)?;
        let mouth = match view {
            ThreadView::Oblique => {
                if row.external {
                    visible_end(projection, row, axis, frame.n)
                } else {
                    visible_mouth(projection, row, axis, frame.n)
                }
            }
            ThreadView::Side | ThreadView::End => None,
        };
        Some(Self {
            row,
            axis,
            view,
            frame,
            mouth,
        })
    }

    fn bore_visible(&self, projection: &Projection) -> bool {
        match self.view {
            ThreadView::Side => side_visible(projection, self.row),
            ThreadView::End => rims(projection, self.row, self.axis).any(|rim| rim.visible),
            ThreadView::Oblique => self.mouth.is_some(),
        }
    }

    /// The stretches along the axis, from the thread's start, where a local cut
    /// opens the bore. `None` for a bore no such cut reaches: its lines are one
    /// piece each, open or not over their whole length.
    fn opened(&self, projection: &Projection) -> Option<Vec<[f64; 2]>> {
        if self.view != ThreadView::Side {
            return None;
        }
        let along = projected_direction(self.frame, self.axis);
        let start = project(self.frame, self.row.center);
        let at =
            |point: &[f64; 2]| (point[0] - start[0]) * along[0] + (point[1] - start[1]) * along[1];
        let mut open: Vec<[f64; 2]> = projection
            .regions
            .iter()
            .flat_map(|region| &region.loops)
            // Only a border leaves a region curve without a face, so the
            // regions of a complete section never come here. One with ends has
            // such curves too, and is not asked.
            .filter(|loop_| loop_.curves.iter().any(|curve| curve.face.is_none()))
            .flat_map(|loop_| &loop_.curves)
            .filter(|curve| curve.face == Some(self.row.face))
            .filter_map(|curve| match &curve.curve {
                Curve2d::Line { p0, p1 } => {
                    let (a, b) = (at(p0), at(p1));
                    Some([a.min(b).max(0.0), a.max(b).min(self.row.length)])
                }
                _ => None,
            })
            .filter(|[from, to]| to > from)
            .collect();
        if open.is_empty() {
            return None;
        }
        open.sort_by(|a, b| a[0].total_cmp(&b[0]));
        let slack = 1e-6 * self.row.length;
        let mut merged: Vec<[f64; 2]> = Vec::new();
        for [from, to] in open {
            match merged.last_mut() {
                Some(last) if from <= last[1] + slack => last[1] = last[1].max(to),
                _ => merged.push([from, to]),
            }
        }
        Some(merged)
    }

    /// The side view's lines where a local cut opens part of the bore: visible
    /// over the open stretches, and hidden lines over the rest.
    fn opened_pieces(
        &self,
        open: &[[f64; 2]],
        options: LineOptions,
    ) -> Vec<(ThreadPart, Curve2d, ThreadStyle)> {
        let length = self.row.length;
        let slack = 1e-6 * length;
        let mut stretches: Vec<([f64; 2], bool)> = Vec::new();
        let mut reached = 0.0;
        for [from, to] in open {
            stretches.push(([reached, *from], false));
            stretches.push(([*from, *to], true));
            reached = *to;
        }
        stretches.push(([reached, length], false));
        let mut pieces = Vec::new();
        for ([from, to], visible) in stretches {
            let look = thread_style(self.view, visible, options);
            let (Some(look), true) = (look, to - from > slack) else {
                continue;
            };
            for part in [ThreadPart::Major, ThreadPart::MajorB] {
                let Some([start, _]) = self.span(part) else {
                    continue;
                };
                let end = |t| project(self.frame, add3(start, scale3(self.axis, t)));
                pieces.push((
                    part,
                    Curve2d::Line {
                        p0: end(from),
                        p1: end(to),
                    },
                    look,
                ));
            }
            if length - to <= slack {
                pieces.extend(
                    self.curve(ThreadPart::End)
                        .map(|curve| (ThreadPart::End, curve, look)),
                );
            }
        }
        pieces
    }

    fn parts(&self) -> &'static [ThreadPart] {
        match self.view {
            ThreadView::Side => &[ThreadPart::Major, ThreadPart::MajorB, ThreadPart::End],
            ThreadView::End | ThreadView::Oblique => &[ThreadPart::Major],
        }
    }

    /// The radius the thread's thin lines and arc are drawn at: the major
    /// radius of a bore (outside the minor wall outline) or the minor radius
    /// of a shaft (inside the major outline).
    pub(super) fn thread_radius(&self) -> f64 {
        if self.row.external {
            self.row.minor
        } else {
            self.row.major
        }
    }

    /// The centre of the major circle a view that shows it as a circle or an
    /// ellipse draws; the thread's start where the view sees no mouth.
    pub(super) fn centre(&self) -> [f64; 3] {
        self.mouth.unwrap_or(self.row.center)
    }

    /// The model-space ends of a line of the side view: a major line runs from
    /// the thread's start to its end, the thread end from one to the other.
    pub(super) fn span(&self, part: ThreadPart) -> Option<[[f64; 3]; 2]> {
        if self.view != ThreadView::Side {
            return None;
        }
        // `n x axis` appears a quarter turn counter-clockwise from the axis.
        // The thin lines sit at the thread radius; the thread end spans the
        // major diameter on both a bore and a shaft.
        let across = normalised(cross(self.frame.n, self.axis))?;
        let reach = |radius: f64| scale3(across, radius);
        let start = self.row.center;
        let end = add3(start, scale3(self.axis, self.row.length));
        Some(match part {
            ThreadPart::Major => {
                let side = reach(self.thread_radius());
                [sub3(start, side), sub3(end, side)]
            }
            ThreadPart::MajorB => {
                let side = reach(self.thread_radius());
                [add3(start, side), add3(end, side)]
            }
            ThreadPart::End => {
                let side = reach(self.row.major);
                [sub3(end, side), add3(end, side)]
            }
        })
    }

    /// One part's line in the view's model 2D frame, whether or not the view's
    /// line options draw it. A view that sees one major circle has one line for
    /// both major parts and none for the end.
    pub(super) fn curve(&self, part: ThreadPart) -> Option<Curve2d> {
        match (self.view, part) {
            (ThreadView::Side, _) => {
                let [p0, p1] = self.span(part)?.map(|end| project(self.frame, end));
                Some(Curve2d::Line { p0, p1 })
            }
            (_, ThreadPart::End) => None,
            // The open quarter is in the upper right of the sheet.
            (ThreadView::End, _) => Some(Curve2d::Arc {
                center: project(self.frame, self.centre()),
                radius: self.thread_radius(),
                angle_start: FRAC_PI_2,
                angle_end: TAU,
            }),
            (ThreadView::Oblique, _) => self.mouth_curve(),
        }
    }

    /// The major diameter on a mouth seen obliquely: the end view's three-quarter
    /// arc drawn in the thread's own plane, so it appears as an ellipse arc. The
    /// open quarter lies between the plane's directions nearest sheet right and
    /// sheet up, which turns into the end view's as the view swings onto the axis.
    fn mouth_curve(&self) -> Option<Curve2d> {
        let frame = self.frame;
        // The axis turned toward the viewer, so counter-clockwise about it is
        // counter-clockwise on the sheet.
        let lean = dot(self.axis, frame.n);
        let facing = scale3(self.axis, lean.signum());
        // The one diameter parallel to the sheet keeps its length: the ellipse's
        // long axis. The one across it is foreshortened by the lean.
        let long = normalised(cross(frame.n, facing))?;
        let short = cross(facing, long);
        let right = normalised(sub3(frame.x, scale3(self.axis, dot(frame.x, self.axis))))?;
        let open = dot(right, short).atan2(dot(right, long));
        let on_sheet = project(frame, long);
        let radius = self.thread_radius();
        Some(Curve2d::Ellipse {
            center: project(frame, self.centre()),
            a: radius,
            b: radius * lean.abs(),
            rotation: on_sheet[1].atan2(on_sheet[0]),
            t0: open + FRAC_PI_2,
            t1: open + TAU,
        })
    }

    /// The edge row of the visible bore rim nearest the viewer, which is the
    /// bore's own circle in an end view.
    pub(super) fn front_rim(&self, projection: &Projection) -> Option<usize> {
        let toward_viewer = dot(self.axis, self.frame.n);
        rims(projection, self.row, self.axis)
            .filter(|rim| rim.visible)
            .max_by(|a, b| (a.along * toward_viewer).total_cmp(&(b.along * toward_viewer)))
            .map(|rim| rim.edge)
    }
}

/// A thread curve carried into sheet millimetres.
pub(crate) fn on_sheet(curve: &Curve2d, placement: &Placement, style: Style) -> Option<Primitive> {
    match curve {
        Curve2d::Line { p0, p1 } => Some(Primitive::Line {
            a: placement.model_to_sheet(*p0),
            b: placement.model_to_sheet(*p1),
            style,
        }),
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => Some(Primitive::Arc {
            centre: placement.model_to_sheet(*center),
            radius: radius * placement.scale,
            start_angle: *angle_start,
            end_angle: *angle_end,
            ccw: true,
            style,
        }),
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => Some(Primitive::EllipseArc {
            centre: placement.model_to_sheet(*center),
            a: a * placement.scale,
            b: b * placement.scale,
            rotation: *rotation,
            start_angle: *t0,
            end_angle: *t1,
            style,
        }),
        // No part of a thread is one.
        Curve2d::Polyline { .. } => None,
    }
}

/// The view's body and instance filters, applied to the bore face's body.
pub(crate) fn row_allowed(placement: &Placement, projection: &Projection, row: &ThreadRow) -> bool {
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
pub(crate) fn classify(axis: [f64; 3], dir: [f64; 3]) -> Option<ThreadView> {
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
pub(crate) fn side_visible(projection: &Projection, row: &ThreadRow) -> bool {
    let silhouette = projection.segments.iter().any(|segment| {
        segment.source_kind == 1 && segment.source == row.face && segment.class & 1 != 0
    });
    silhouette
        || projection.regions.iter().any(|region| {
            region.loops.iter().any(|loop_| {
                loop_
                    .curves
                    .iter()
                    .any(|curve| curve.face == Some(row.face))
            })
        })
}

/// A drawn piece of a circle where a bore begins or ends.
#[derive(Clone, Copy)]
struct Rim {
    /// The distance from the thread start along the axis.
    along: f64,
    visible: bool,
    /// The circle's edge row.
    edge: usize,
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
    let tolerance = 1e-6 * row.wall.max(1.0);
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
        if (radius - row.wall).abs() > tolerance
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
            edge: segment.source as usize,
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
    let slack = 1e-3 * row.wall;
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

/// A shaft has no mouth to look into: its oblique view draws the thread arc on
/// the visible end circle nearest the viewer.
fn visible_end(
    projection: &Projection,
    row: &ThreadRow,
    axis: [f64; 3],
    toward_viewer: [f64; 3],
) -> Option<[f64; 3]> {
    let view_side = dot(axis, toward_viewer);
    let slack = 1e-3 * row.wall;
    rims(projection, row, axis)
        .filter(|rim| rim.visible && (-slack..=row.length + slack).contains(&rim.along))
        .max_by(|a, b| (a.along * view_side).total_cmp(&(b.along * view_side)))
        .map(|rim| add3(row.center, scale3(axis, rim.along)))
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

    /// The drawn lines alone, which most of these tests read.
    fn thread_marks(placement: &Placement, projection: &Projection) -> Vec<Primitive> {
        super::thread_marks(placement, projection, None)
            .into_iter()
            .map(|(primitive, _)| primitive)
            .collect()
    }

    fn picks(primitives: &[Primitive]) -> Vec<&str> {
        primitives
            .iter()
            .filter_map(|primitive| primitive.style().pick.as_deref())
            .collect()
    }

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
            wall: 2.5,
            minor: 2.5,
            major: 3.0,
            external: false,
            mark: crate::projection::ThreadMark::Thread {
                nominal: 6.0,
                pitch: 1.0,
                name: None,
            },
        }
    }

    /// A marked M6 shaft: the B-rep wall and thread major are radius 3, the
    /// thin thread lines at the M6 tap drill's radius 2.5.
    fn shaft_row(axis: [f64; 3]) -> ThreadRow {
        ThreadRow {
            wall: 3.0,
            external: true,
            ..row(axis)
        }
    }

    fn shaft_circle() -> EdgeRow {
        EdgeRow {
            geom: EdgeGeom::Circle {
                center: [10.0, 0.0, 0.0],
                radius: 3.0,
                axis: [0.0, 0.0, 1.0],
                x_axis: [1.0, 0.0, 0.0],
                angle_start: 0.0,
                angle_end: TAU,
            },
            ..bore_circle()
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
            depth_extent: None,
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
    fn every_line_of_every_thread_has_a_pick_of_its_own() {
        // Two holes in one part, so a hover on one line must name its hole too.
        let mut projection = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        projection.strings.push("?other".to_string());
        let mut other = projection.faces[0].clone();
        other.query = 2;
        projection.faces.push(other);
        projection.segments.push(segment(0x11, 1, 1));
        let mut second = row(ACROSS);
        second.face = 1;
        projection.threads.push(second);
        let marks = super::thread_marks(&placement(true), &projection, None);
        let lines: Vec<Primitive> = marks.iter().map(|(line, _)| line.clone()).collect();
        assert_eq!(
            picks(&lines),
            vec![
                "h:v1:?bore:major",
                "h:v1:?bore:major_b",
                "h:v1:?bore:end",
                "h:v1:?other:major",
                "h:v1:?other:major_b",
                "h:v1:?other:end",
            ]
        );
        assert_eq!(
            marks[4].1,
            PickTarget::Thread {
                view: "v1".to_string(),
                face: "?other".to_string(),
                part: ThreadPart::MajorB,
                instance: None,
            }
        );
    }

    #[test]
    fn a_thread_in_an_assembly_names_its_instance() {
        let mut projection = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        projection.strings.push("plate-1".to_string());
        projection.bodies[0].instance_path = Some(2);
        let out = thread_marks(&placement(true), &projection);
        assert_eq!(out.len(), 3);
        assert_eq!(picks(&out)[0], "h:v1:plate-1:?bore:major");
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
                    face: Some(0),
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
    fn a_local_cut_shows_the_thread_only_where_it_opens_the_bore() {
        let line = |p0, p1, face| RegionCurve {
            curve: Curve2d::Line { p0, p1 },
            face,
        };
        // The bore runs from y = 0 to 8; the border cuts it at 2 and 5.
        let region = Region {
            body: 0,
            loops: vec![RegionLoop {
                outer: true,
                curves: vec![
                    line([12.5, 5.0], [12.5, 2.0], Some(0)),
                    line([12.5, 2.0], [16.0, 2.0], None),
                    line([16.0, 2.0], [16.0, 5.0], None),
                    line([16.0, 5.0], [12.5, 5.0], None),
                ],
            }],
        };
        let of = |hidden| {
            let projection = projection(Vec::new(), Vec::new(), vec![region.clone()], ACROSS);
            thread_marks(&placement(hidden), &projection)
        };
        let spans: Vec<(u32, [f64; 2])> = of(true)
            .iter()
            .map(|primitive| match primitive {
                Primitive::Line { a, b, style } => (style.id, [a[1] - 100.0, b[1] - 100.0]),
                other => panic!("a side view draws lines, got {other:?}"),
            })
            .collect();
        let near = |got: [f64; 2], want: [f64; 2]| {
            (got[0] - want[0]).abs() < 1e-9 && (got[1] - want[1]).abs() < 1e-9
        };
        let wanted = [
            (style::HIDDEN, [0.0, 2.0]),
            (style::HIDDEN, [0.0, 2.0]),
            (style::THIN, [2.0, 5.0]),
            (style::THIN, [2.0, 5.0]),
            (style::HIDDEN, [5.0, 8.0]),
            (style::HIDDEN, [5.0, 8.0]),
            (style::HIDDEN, [8.0, 8.0]),
        ];
        assert_eq!(spans.len(), wanted.len(), "{spans:?}");
        for (got, want) in spans.iter().zip(wanted) {
            assert!(got.0 == want.0 && near(got.1, want.1), "{got:?} {want:?}");
        }
        assert_eq!(style_ids(&of(false)), vec![style::THIN; 2]);
    }

    #[test]
    fn section_ends_do_not_take_a_cut_border_for_a_local_cut() {
        let line = |p0, p1, face| RegionCurve {
            curve: Curve2d::Line { p0, p1 },
            face,
        };
        // The same border loop a local cut leaves, which bounds the section's
        // own cut and is not an opening of the bore.
        let region = Region {
            body: 0,
            loops: vec![RegionLoop {
                outer: true,
                curves: vec![
                    line([12.5, 5.0], [12.5, 2.0], Some(0)),
                    line([12.5, 2.0], [16.0, 2.0], None),
                    line([16.0, 2.0], [16.0, 5.0], None),
                    line([16.0, 5.0], [12.5, 5.0], None),
                ],
            }],
        };
        let projection = projection(Vec::new(), Vec::new(), vec![region], ACROSS);
        let ends = crate::section_ends::EndsRequest {
            axis: 1,
            start: None,
            end: Some(7.0),
            wave: Vec::new(),
        };
        let marks = super::thread_marks(&placement(true), &projection, Some(&ends));
        let lines: Vec<Primitive> = marks.into_iter().map(|(primitive, _)| primitive).collect();
        // The whole run up to the end is visible, not split at the border's 2
        // and 5, and the thread end past the section is gone.
        assert_eq!(style_ids(&lines), vec![style::THIN, style::THIN]);
        let spans: Vec<[f64; 2]> = lines
            .iter()
            .map(|primitive| match primitive {
                Primitive::Line { a, b, .. } => [a[1] - 100.0, b[1] - 100.0],
                other => panic!("a side view draws lines, got {other:?}"),
            })
            .collect();
        for span in spans {
            assert!(
                (span[0] - 0.0).abs() < 1e-9 && (span[1] - 7.0).abs() < 1e-9,
                "{span:?}"
            );
        }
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
        assert_eq!(picks(&out), vec!["h:v1:?bore:major"]);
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
        assert_eq!(picks(&out), vec!["h:v1:?bore:major"]);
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
    fn a_shaft_side_view_draws_thin_minor_lines_inside_the_outline_and_a_major_end() {
        let mut marked = projection(vec![segment(0x11, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        marked.threads[0] = shaft_row(ACROSS);
        let out = thread_marks(&placement(true), &marked);
        assert_eq!(
            style_ids(&out),
            vec![style::THIN, style::THIN, style::VISIBLE]
        );
        assert!((length(&out[0]) - 8.0).abs() < 1e-9);
        assert!((length(&out[1]) - 8.0).abs() < 1e-9);
        let xs: Vec<f64> = out[..2]
            .iter()
            .map(|primitive| match primitive {
                Primitive::Line { a, b, .. } => {
                    assert!((a[0] - b[0]).abs() < 1e-9, "parallel to the axis");
                    a[0]
                }
                other => panic!("a line expected, got {other:?}"),
            })
            .collect();
        // The thin lines sit inside the shaft outline: radius 2.5, not 3.
        assert!((xs[0].min(xs[1]) - 107.5).abs() < 1e-9, "{xs:?}");
        assert!((xs[0].max(xs[1]) - 112.5).abs() < 1e-9, "{xs:?}");
        // The thread end still spans the major diameter across the shaft.
        assert!((length(&out[2]) - 6.0).abs() < 1e-9);

        let mut hidden_projection =
            projection(vec![segment(0x10, 1, 0)], Vec::new(), Vec::new(), ACROSS);
        hidden_projection.threads[0] = shaft_row(ACROSS);
        assert_eq!(
            style_ids(&thread_marks(&placement(true), &hidden_projection)),
            vec![style::HIDDEN; 3]
        );
        assert!(thread_marks(&placement(false), &hidden_projection).is_empty());
    }

    #[test]
    fn a_shaft_end_view_draws_the_three_quarter_arc_at_the_minor_radius() {
        let mut projection = projection(
            vec![segment(0x01, 0, 0)],
            vec![shaft_circle()],
            Vec::new(),
            ALONG,
        );
        projection.threads[0] = shaft_row(ALONG);
        let out = thread_marks(&placement(true), &projection);
        assert_eq!(style_ids(&out), vec![style::THIN]);
        let Primitive::Arc {
            radius,
            start_angle,
            end_angle,
            ccw,
            ..
        } = &out[0]
        else {
            panic!("an arc expected, got {:?}", out[0]);
        };
        assert!((radius - 2.5).abs() < 1e-9);
        assert!(*ccw);
        assert!((start_angle - FRAC_PI_2).abs() < 1e-12);
        assert!((end_angle - TAU).abs() < 1e-12);

        let mut hidden = projection.clone();
        hidden.segments[0].class = 0x00;
        assert!(thread_marks(&placement(true), &hidden).is_empty());
    }

    #[test]
    fn a_shaft_oblique_view_draws_the_arc_on_the_visible_end() {
        let shaft = |class: u8, along: f64, axis: [f64; 3]| {
            let mut circle = shaft_circle();
            if let EdgeGeom::Circle {
                center,
                axis: rim_axis,
                ..
            } = &mut circle.geom
            {
                *center = add3(*center, scale3(axis, along));
                *rim_axis = axis;
            }
            let mut projection =
                projection(vec![segment(class, 0, 0)], vec![circle], Vec::new(), axis);
            projection.threads[0] = shaft_row(axis);
            projection
        };
        let out = thread_marks(&placement(true), &shaft(0x01, 0.0, AWAY));
        assert_eq!(style_ids(&out), vec![style::THIN]);
        let points = arc_points(&out[0], 3);
        for (got, want) in points.iter().zip([
            [110.0, 102.0],
            [107.5, 100.0],
            [110.0, 98.0],
            [112.5, 100.0],
        ]) {
            assert!(
                (got[0] - want[0]).abs() < 1e-9 && (got[1] - want[1]).abs() < 1e-9,
                "{points:?}"
            );
        }
        // The far end is the visible end when the view looks from that side.
        let far = thread_marks(&placement(true), &shaft(0x01, 8.0, TOWARD));
        let [Primitive::EllipseArc { centre, a, b, .. }] = far.as_slice() else {
            panic!("one ellipse arc expected, got {far:?}");
        };
        assert!((centre[0] - 110.0).abs() < 1e-9 && (centre[1] - 104.8).abs() < 1e-9);
        assert!((a - 2.5).abs() < 1e-9 && (b - 2.0).abs() < 1e-9);
        // A hidden end shows no arc.
        assert!(thread_marks(&placement(true), &shaft(0x00, 0.0, AWAY)).is_empty());
    }

    #[test]
    fn a_shaft_oblique_view_ignores_a_rim_outside_the_marked_run() {
        let mut circle = shaft_circle();
        if let EdgeGeom::Circle {
            center,
            axis: rim_axis,
            ..
        } = &mut circle.geom
        {
            *center = add3(*center, scale3(AWAY, 20.0));
            *rim_axis = AWAY;
        }
        let mut projection = projection(vec![segment(0x01, 0, 0)], vec![circle], Vec::new(), AWAY);
        projection.threads[0] = shaft_row(AWAY);
        assert!(thread_marks(&placement(true), &projection).is_empty());
    }

    #[test]
    fn a_section_through_a_shaft_keeps_its_thin_lines_inside_the_outline() {
        let region = Region {
            body: 0,
            loops: vec![RegionLoop {
                outer: true,
                curves: vec![RegionCurve {
                    curve: Curve2d::Line {
                        p0: [0.0, 0.0],
                        p1: [1.0, 0.0],
                    },
                    face: Some(0),
                }],
            }],
        };
        let mut projection = projection(Vec::new(), Vec::new(), vec![region], ACROSS);
        projection.threads[0] = shaft_row(ACROSS);
        let out = thread_marks(&placement(true), &projection);
        assert_eq!(
            style_ids(&out),
            vec![style::THIN, style::THIN, style::VISIBLE]
        );
        for line in &out[..2] {
            let Primitive::Line { a, .. } = line else {
                panic!("a side view draws lines");
            };
            assert!(
                ((a[0] - 110.0).abs() - 2.5).abs() < 1e-9,
                "at the minor radius: {a:?}"
            );
        }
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

//! Resolving one stored anchor to a point in its view's model 2D frame.

use crate::doc::features::{Anchor, AnchorRole, Extreme};
use crate::frames::ViewFrame;
use crate::layout;
use crate::projection::{Curve2d, EdgeGeom, Projection, SurfaceFacts, Vec3};
use crate::resolutions::{anchor_state, ResolutionStore};

/// The three-valued resolution plus "no answer yet". It mirrors
/// [`crate::resolutions::AnchorState`] without its resolved query, because the
/// derive only needs what the state means for the picture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnchorState {
    Pending,
    Resolved,
    Ambiguous,
    Unresolved,
}

/// A projected line: one point and its unit direction in view 2D.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Line2 {
    pub point: [f64; 2],
    pub dir: [f64; 2],
}

/// A projected circle or arc.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Circle2 {
    pub centre: [f64; 2],
    pub radius: f64,
}

/// What an element projects to, once its role is applied.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnchorClass {
    Point,
    Line,
    Circle,
    Arc,
    Ellipse,
    Outline,
    Axis,
    SectionEdge,
}

impl AnchorClass {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Point => "point",
            Self::Line => "line",
            Self::Circle => "circle",
            Self::Arc => "arc",
            Self::Ellipse => "ellipse",
            Self::Outline => "outline",
            Self::Axis => "axis",
            Self::SectionEdge => "section_edge",
        }
    }
}

/// How far a circle's axis may lean off the view normal and still count as
/// face on (or off it and still count as edge on). Solved assembly poses come
/// from the mate solver and are only good to about 1e-8 rad, so the tighter
/// 1e-9 test refused circles that visually sit face on. This margin still
/// keeps a visibly oblique circle out.
pub(crate) const FACE_ON_TOL_RAD: f64 = 1e-6;

#[derive(Clone, Debug, PartialEq)]
pub struct AnchorGeometry {
    pub point: [f64; 2],
    pub line: Option<Line2>,
    pub circle: Option<Circle2>,
    /// A partial circle's projected angular span in view 2D: start angle and
    /// counter-clockwise sweep end. Absent for a full circle.
    pub arc_span: Option<(f64, f64)>,
    /// A line edge's projected ends, for a one-anchor extent.
    pub span: Option<[[f64; 2]; 2]>,
    /// A circle or arc's 3D axis, kept even when off face on so the derive
    /// can name the face-on requirement.
    pub axis: Option<Vec3>,
    /// The source body row, so annotation geometry honours a view's bodies.
    pub body: u32,
    /// The source face row for an axis, outline or section-edge anchor.
    pub face: Option<usize>,
    pub class: AnchorClass,
}

/// One anchor's answer.
#[derive(Clone, Debug)]
pub(crate) struct AnchorAnswer {
    pub state: AnchorState,
    pub geometry: Option<AnchorGeometry>,
    /// A sentence the dimension's message falls back to when the state alone
    /// does not say enough.
    pub detail: Option<String>,
}

impl AnchorAnswer {
    fn failed(state: AnchorState) -> Self {
        Self {
            state,
            geometry: None,
            detail: None,
        }
    }

    fn resolved(geometry: AnchorGeometry) -> Self {
        Self {
            state: AnchorState::Resolved,
            geometry: Some(geometry),
            detail: None,
        }
    }

    fn unresolved(detail: impl Into<String>) -> Self {
        Self {
            state: AnchorState::Unresolved,
            geometry: None,
            detail: Some(detail.into()),
        }
    }
}

/// Resolve one anchor against one view's projection. `scale` is sheet
/// millimetres per model unit, used only for the 1e-6 sheet-mm tie rule.
#[allow(clippy::too_many_arguments)]
pub(crate) fn resolve(
    anchor: &Anchor,
    projection: Option<&Projection>,
    frame: ViewFrame,
    generation: Option<&str>,
    source_doc_id: &str,
    resolutions: &ResolutionStore,
    scale: f64,
) -> AnchorAnswer {
    let state = anchor_state(
        resolutions,
        source_doc_id,
        generation,
        &anchor.r#ref,
        anchor.instance.as_deref(),
    );
    let state = match state {
        crate::resolutions::AnchorState::Pending => AnchorState::Pending,
        crate::resolutions::AnchorState::Ambiguous => {
            return AnchorAnswer::failed(AnchorState::Ambiguous)
        }
        crate::resolutions::AnchorState::Unresolved(detail) => {
            return match detail {
                Some(detail) => AnchorAnswer::unresolved(detail),
                None => AnchorAnswer::failed(AnchorState::Unresolved),
            }
        }
        crate::resolutions::AnchorState::Resolved(minted) => {
            let Some(projection) = projection else {
                return AnchorAnswer::failed(AnchorState::Pending);
            };
            return lookup(projection, frame, &minted, anchor, scale)
                .unwrap_or_else(|| AnchorAnswer::unresolved("its reference is not in this view"));
        }
    };
    AnchorAnswer::failed(state)
}

fn lookup(
    projection: &Projection,
    frame: ViewFrame,
    minted: &str,
    anchor: &Anchor,
    scale: f64,
) -> Option<AnchorAnswer> {
    let on_instance =
        |body: u32| projection.body_matches_instance(body, anchor.instance.as_deref());
    match &anchor.role {
        AnchorRole::Vertex => {
            let vertex = projection.vertices.iter().find(|row| {
                on_instance(row.body) && projection.vertex_query(row) == Some(minted)
            })?;
            Some(AnchorAnswer::resolved(AnchorGeometry {
                point: project(frame, vertex.point),
                line: None,
                circle: None,
                arc_span: None,
                span: None,
                axis: None,
                body: vertex.body,
                face: None,
                class: AnchorClass::Point,
            }))
        }
        AnchorRole::Outline { extreme } => Some(outline(
            projection,
            frame,
            minted,
            *extreme,
            scale,
            anchor.instance.as_deref(),
        )),
        AnchorRole::Axis => axis(projection, frame, minted, anchor.instance.as_deref()),
        AnchorRole::SectionEdge { extreme } => Some(section_edge(
            projection,
            frame,
            minted,
            *extreme,
            scale,
            anchor.instance.as_deref(),
        )),
        role => {
            let edge = projection
                .edges
                .iter()
                .find(|row| on_instance(row.body) && projection.edge_query(row) == Some(minted))?;
            edge_geometry(frame, edge.body, &edge.geom, role)
        }
    }
}

pub(super) fn edge_geometry(
    frame: ViewFrame,
    body: u32,
    geom: &EdgeGeom,
    role: &AnchorRole,
) -> Option<AnchorAnswer> {
    match geom {
        EdgeGeom::Line { start, end } => {
            let p0 = project(frame, *start);
            let p1 = project(frame, *end);
            let line = line_between(p0, p1);
            let point = match role {
                AnchorRole::Start => p0,
                AnchorRole::End => p1,
                _ => midpoint(p0, p1),
            };
            Some(AnchorAnswer::resolved(AnchorGeometry {
                point,
                line,
                circle: None,
                arc_span: None,
                span: Some([p0, p1]),
                axis: None,
                body,
                face: None,
                class: AnchorClass::Line,
            }))
        }
        EdgeGeom::Circle {
            center,
            radius,
            axis,
            x_axis,
            angle_start,
            angle_end,
        } => Some(circle_geometry(
            frame,
            body,
            *center,
            *radius,
            *axis,
            *x_axis,
            *angle_start,
            *angle_end,
            role,
        )),
        EdgeGeom::Ellipse { .. } => Some(AnchorAnswer::unresolved(
            "an ellipse is neither a line nor a circle",
        )),
        EdgeGeom::Spline { .. } => Some(AnchorAnswer::unresolved(
            "a spline has no closed-form dimension",
        )),
    }
}

#[allow(clippy::too_many_arguments)]
fn circle_geometry(
    frame: ViewFrame,
    body: u32,
    center: Vec3,
    radius: f64,
    axis: Vec3,
    x_axis: Vec3,
    angle_start: f64,
    angle_end: f64,
    role: &AnchorRole,
) -> AnchorAnswer {
    let centre = project(frame, center);
    if edge_on(axis, frame.n) {
        if let Some(span) = edge_on_span(frame, center, radius, axis) {
            let point = match role {
                AnchorRole::Start => span[0],
                AnchorRole::End => span[1],
                _ => centre,
            };
            return AnchorAnswer::resolved(AnchorGeometry {
                point,
                line: line_between(span[0], span[1]),
                circle: None,
                arc_span: None,
                span: Some(span),
                axis: Some(axis),
                body,
                face: None,
                class: AnchorClass::Line,
            });
        }
    }
    let y_axis = normalised(cross(axis, x_axis)).unwrap_or([0.0, 1.0, 0.0]);
    let point_on = |angle: f64| {
        let (sin, cos) = angle.sin_cos();
        project(
            frame,
            [
                center[0] + radius * (cos * x_axis[0] + sin * y_axis[0]),
                center[1] + radius * (cos * x_axis[1] + sin * y_axis[1]),
                center[2] + radius * (cos * x_axis[2] + sin * y_axis[2]),
            ],
        )
    };
    let sweep = sweep_of(angle_start, angle_end);
    let point = match role {
        AnchorRole::Start => point_on(angle_start),
        AnchorRole::End => point_on(angle_end),
        AnchorRole::Mid => point_on(angle_start + sweep * 0.5),
        _ => centre,
    };
    let face_on_view = face_on(axis, frame.n);
    let full_turn = sweep >= std::f64::consts::TAU - 1e-9;
    // The projected circle may run clockwise when the edge's axis points away
    // from the viewer, so the span is re-expressed as a view 2D CCW interval.
    let arc_span = if face_on_view && !full_turn {
        let angle_of = |point: [f64; 2]| {
            let radial = [point[0] - centre[0], point[1] - centre[1]];
            radial[1].atan2(radial[0])
        };
        let u = projected_direction(frame, x_axis);
        let v = projected_direction(frame, y_axis);
        let ccw = u[0] * v[1] - u[1] * v[0] >= 0.0;
        let start = if ccw {
            angle_of(point_on(angle_start))
        } else {
            angle_of(point_on(angle_end))
        }
        .rem_euclid(std::f64::consts::TAU);
        Some((start, start + sweep))
    } else {
        None
    };
    let class = if !face_on_view {
        AnchorClass::Ellipse
    } else if full_turn {
        AnchorClass::Circle
    } else {
        AnchorClass::Arc
    };
    AnchorAnswer::resolved(AnchorGeometry {
        point,
        line: None,
        circle: face_on_view.then_some(Circle2 { centre, radius }),
        arc_span,
        span: None,
        axis: Some(axis),
        body,
        face: None,
        class,
    })
}

/// Whether a circle's axis is parallel to the view normal (either sign)
/// within the solved-pose tolerance. `atan2` of the cross and dot keeps the
/// small angle accurate where `acos` rounds 1e-8 rad to zero.
pub(crate) fn face_on(axis: Vec3, n: Vec3) -> bool {
    axis_angle(axis, n).is_some_and(|(along, across)| across.atan2(along) <= FACE_ON_TOL_RAD)
}

/// Whether a circle's axis lies in the view plane within the same tolerance.
pub(crate) fn edge_on(axis: Vec3, n: Vec3) -> bool {
    axis_angle(axis, n).is_some_and(|(along, across)| along.atan2(across) <= FACE_ON_TOL_RAD)
}

/// The absolute dot product and cross-product length of two nonzero vectors.
fn axis_angle(a: Vec3, b: Vec3) -> Option<(f64, f64)> {
    let la = dot(a, a).sqrt();
    let lb = dot(b, b).sqrt();
    if !la.is_finite() || !lb.is_finite() || la <= 0.0 || lb <= 0.0 {
        return None;
    }
    let across = cross(a, b);
    let cross_len = dot(across, across).sqrt();
    if !cross_len.is_finite() {
        return None;
    }
    Some((dot(a, b).abs(), cross_len))
}

/// An edge-on circle's projected diameter, in view 2D, from the projected
/// axis's perpendicular. The sign order is fixed so a role and the span agree.
pub(super) fn edge_on_span(
    frame: ViewFrame,
    center: Vec3,
    radius: f64,
    axis: Vec3,
) -> Option<[[f64; 2]; 2]> {
    let centre = project(frame, center);
    let projected = projected_direction(frame, axis);
    let perpendicular = normalised2([-projected[1], projected[0]])?;
    Some([
        [
            centre[0] - radius * perpendicular[0],
            centre[1] - radius * perpendicular[1],
        ],
        [
            centre[0] + radius * perpendicular[0],
            centre[1] + radius * perpendicular[1],
        ],
    ])
}

pub(super) fn outline(
    projection: &Projection,
    frame: ViewFrame,
    minted: &str,
    extreme: Extreme,
    scale: f64,
    instance: Option<&str>,
) -> AnchorAnswer {
    let Some(face_index) = projection.faces.iter().position(|row| {
        projection.body_matches_instance(row.body, instance)
            && projection.face_query(row) == Some(minted)
    }) else {
        return AnchorAnswer::unresolved("its face is not in this view");
    };
    let face_body = projection.faces[face_index].body;
    let axis = extreme.axis();
    let pieces: Vec<&Curve2d> = projection
        .segments
        .iter()
        .filter(|segment| segment.source_kind == 1 && segment.source as usize == face_index)
        .map(|segment| &segment.curve)
        .collect();
    // A curved face's silhouette may have only its visible side drawn: HLR
    // drops a seam. When the projected axis is parallel to the other view axis,
    // the face table's radius is the authority for the named extreme.
    if let SurfaceFacts::Cylinder {
        origin,
        axis: face_axis,
        radius,
    }
    | SurfaceFacts::Cone {
        origin,
        axis: face_axis,
        radius,
        ..
    } = &projection.faces[face_index].facts
    {
        let projected_axis = projected_direction(frame, *face_axis);
        let other = 1 - axis;
        if projected_axis[axis].abs() <= 1e-9 && projected_axis[other].abs() > 1e-9 {
            return silhouette(
                frame, face_body, face_index, *origin, *face_axis, *radius, extreme,
            );
        }
    }
    let want_min = extreme.sign() < 0.0;
    let mut best: Option<(f64, &Curve2d)> = None;
    let mut tied: Vec<f64> = Vec::new();
    for curve in &pieces {
        let bbox = layout::curve_bbox(curve);
        if !bbox.min[0].is_finite() {
            continue;
        }
        let value = if want_min {
            bbox.min[axis]
        } else {
            bbox.max[axis]
        };
        let keep = match best {
            None => true,
            Some((other, _)) if want_min => value < other,
            Some((other, _)) => value > other,
        };
        if keep {
            best = Some((value, curve));
            tied.clear();
            tied.push(value);
        } else if (value - best.expect("a best piece").0).abs() * scale <= 1e-6 {
            tied.push(value);
        }
    }
    if let Some((_, curve)) = best {
        if tied.len() > 1 {
            return AnchorAnswer::failed(AnchorState::Ambiguous);
        }
        return AnchorAnswer::resolved(AnchorGeometry {
            point: curve_extreme(curve, extreme),
            line: match curve {
                Curve2d::Line { p0, p1 } => line_between(*p0, *p1),
                _ => None,
            },
            circle: None,
            arc_span: None,
            span: match curve {
                Curve2d::Line { p0, p1 } => Some([*p0, *p1]),
                _ => None,
            },
            axis: None,
            body: face_body,
            face: Some(face_index),
            class: AnchorClass::Outline,
        });
    }
    AnchorAnswer::unresolved("its face has no outline in this view")
}

fn silhouette(
    frame: ViewFrame,
    body: u32,
    face_index: usize,
    origin: Vec3,
    axis: Vec3,
    radius: f64,
    extreme: Extreme,
) -> AnchorAnswer {
    let axis2 = projected_direction(frame, axis);
    let Some(perpendicular) = normalised2([-axis2[1], axis2[0]]) else {
        return AnchorAnswer::unresolved("its face is seen face on, with no outline extreme");
    };
    let centre = project(frame, origin);
    let along = perpendicular[extreme.axis()];
    let sign = if (along >= 0.0) == (extreme.sign() > 0.0) {
        1.0
    } else {
        -1.0
    };
    let point = [
        centre[0] + sign * radius * perpendicular[0],
        centre[1] + sign * radius * perpendicular[1],
    ];
    AnchorAnswer::resolved(AnchorGeometry {
        point,
        line: None,
        circle: None,
        arc_span: None,
        span: None,
        axis: None,
        body,
        face: Some(face_index),
        class: AnchorClass::Outline,
    })
}

/// A section cut curve: the region loop edges of one source face. A face cut
/// into several pieces is ambiguous until an extreme names which one, the
/// outline rule of step 8. An assembly section names the instance it means.
pub(crate) fn section_edge(
    projection: &Projection,
    _frame: ViewFrame,
    minted: &str,
    extreme: Option<Extreme>,
    scale: f64,
    instance: Option<&str>,
) -> AnchorAnswer {
    let Some(face_index) = projection.faces.iter().position(|row| {
        projection.body_matches_instance(row.body, instance)
            && projection.face_query(row) == Some(minted)
    }) else {
        return AnchorAnswer::unresolved("its face is not in this view");
    };
    let face_body = projection.faces[face_index].body;
    let pieces: Vec<&Curve2d> = projection
        .regions
        .iter()
        .flat_map(|region| region.loops.iter())
        .flat_map(|loop_| loop_.curves.iter())
        .filter(|curve| curve.face as usize == face_index)
        .map(|curve| &curve.curve)
        .collect();
    if pieces.is_empty() {
        return AnchorAnswer::unresolved("its face is not cut in this section");
    }
    let chosen = match extreme {
        None if pieces.len() == 1 => pieces[0],
        None => return AnchorAnswer::failed(AnchorState::Ambiguous),
        Some(extreme) => {
            let axis = extreme.axis();
            let want_min = extreme.sign() < 0.0;
            let value = |curve: &Curve2d| {
                let bbox = layout::curve_bbox(curve);
                if want_min {
                    bbox.min[axis]
                } else {
                    bbox.max[axis]
                }
            };
            let best = pieces.iter().map(|curve| value(curve)).fold(
                if want_min {
                    f64::INFINITY
                } else {
                    f64::NEG_INFINITY
                },
                |seen, value| {
                    if want_min {
                        seen.min(value)
                    } else {
                        seen.max(value)
                    }
                },
            );
            let tied: Vec<&&Curve2d> = pieces
                .iter()
                .filter(|curve| (value(curve) - best).abs() * scale <= 1e-6)
                .collect();
            if tied.len() > 1 {
                return AnchorAnswer::failed(AnchorState::Ambiguous);
            }
            tied[0]
        }
    };
    let chosen: &Curve2d = chosen;
    let point = match extreme {
        Some(extreme) => curve_extreme(chosen, extreme),
        None => match chosen {
            Curve2d::Line { p0, p1 } => midpoint(*p0, *p1),
            Curve2d::Arc { center, .. } | Curve2d::Ellipse { center, .. } => *center,
            Curve2d::Polyline { points } => points.first().copied().unwrap_or([0.0, 0.0]),
        },
    };
    AnchorAnswer::resolved(AnchorGeometry {
        point,
        line: match chosen {
            Curve2d::Line { p0, p1 } => line_between(*p0, *p1),
            _ => None,
        },
        circle: match chosen {
            Curve2d::Arc { center, radius, .. } => Some(Circle2 {
                centre: *center,
                radius: *radius,
            }),
            _ => None,
        },
        arc_span: match chosen {
            Curve2d::Arc {
                angle_start,
                angle_end,
                ..
            } => Some((
                *angle_start,
                *angle_start + sweep_of(*angle_start, *angle_end),
            )),
            _ => None,
        },
        span: match chosen {
            Curve2d::Line { p0, p1 } => Some([*p0, *p1]),
            _ => None,
        },
        axis: None,
        body: face_body,
        face: Some(face_index),
        class: AnchorClass::SectionEdge,
    })
}

fn axis(
    projection: &Projection,
    frame: ViewFrame,
    minted: &str,
    instance: Option<&str>,
) -> Option<AnchorAnswer> {
    let face_index = projection.faces.iter().position(|row| {
        projection.body_matches_instance(row.body, instance)
            && projection.face_query(row) == Some(minted)
    })?;
    let face = &projection.faces[face_index];
    let (origin, axis) = match &face.facts {
        SurfaceFacts::Cylinder { origin, axis, .. }
        | SurfaceFacts::Cone { origin, axis, .. }
        | SurfaceFacts::Sphere { origin, axis, .. }
        | SurfaceFacts::Torus { origin, axis, .. } => (*origin, *axis),
        _ => return Some(AnchorAnswer::unresolved("its face has no axis")),
    };
    let direction = projected_direction(frame, axis);
    Some(AnchorAnswer::resolved(AnchorGeometry {
        point: project(frame, origin),
        line: normalised2(direction).map(|dir| Line2 {
            point: project(frame, origin),
            dir,
        }),
        circle: None,
        arc_span: None,
        span: None,
        axis: Some(axis),
        body: face.body,
        face: Some(face_index),
        class: AnchorClass::Axis,
    }))
}

fn curve_extreme(curve: &Curve2d, extreme: Extreme) -> [f64; 2] {
    let axis = extreme.axis();
    let want_min = extreme.sign() < 0.0;
    let better = |a: f64, b: f64| if want_min { a < b } else { a > b };
    match curve {
        Curve2d::Line { p0, p1 } => {
            if (p0[axis] - p1[axis]).abs() <= 1e-12 {
                midpoint(*p0, *p1)
            } else if better(p0[axis], p1[axis]) {
                *p0
            } else {
                *p1
            }
        }
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let sweep = sweep_of(*angle_start, *angle_end);
            let mut best = [
                center[0] + radius * angle_start.cos(),
                center[1] + radius * angle_start.sin(),
            ];
            let mut candidates = vec![
                best,
                [
                    center[0] + radius * (angle_start + sweep).cos(),
                    center[1] + radius * (angle_start + sweep).sin(),
                ],
            ];
            for quarter in 0..4 {
                let angle = quarter as f64 * std::f64::consts::FRAC_PI_2;
                let inside =
                    (angle - angle_start).rem_euclid(std::f64::consts::TAU) <= sweep + 1e-12;
                if inside {
                    candidates.push([
                        center[0] + radius * angle.cos(),
                        center[1] + radius * angle.sin(),
                    ]);
                }
            }
            for candidate in candidates {
                if better(candidate[axis], best[axis]) {
                    best = candidate;
                }
            }
            best
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => {
            let sweep = sweep_of(*t0, *t1);
            let mut best = layout::ellipse_point(*center, *a, *b, *rotation, *t0);
            for step in 0..=64 {
                let t = *t0 + sweep * step as f64 / 64.0;
                let point = layout::ellipse_point(*center, *a, *b, *rotation, t);
                if better(point[axis], best[axis]) {
                    best = point;
                }
            }
            best
        }
        Curve2d::Polyline { points } => {
            let mut best = points.first().copied().unwrap_or([0.0, 0.0]);
            for point in points {
                if better(point[axis], best[axis]) {
                    best = *point;
                }
            }
            best
        }
    }
}

pub(crate) fn project(frame: ViewFrame, point: Vec3) -> [f64; 2] {
    [dot(point, frame.x), dot(point, frame.y)]
}

fn projected_direction(frame: ViewFrame, direction: Vec3) -> [f64; 2] {
    [dot(direction, frame.x), dot(direction, frame.y)]
}

fn line_between(p0: [f64; 2], p1: [f64; 2]) -> Option<Line2> {
    let direction = [p1[0] - p0[0], p1[1] - p0[1]];
    normalised2(direction).map(|dir| Line2 { point: p0, dir })
}

fn midpoint(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
}

pub(crate) fn normalised2(vector: [f64; 2]) -> Option<[f64; 2]> {
    let length = (vector[0] * vector[0] + vector[1] * vector[1]).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some([vector[0] / length, vector[1] / length])
    }
}

fn normalised(vector: Vec3) -> Option<Vec3> {
    let length = dot(vector, vector).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some([vector[0] / length, vector[1] / length, vector[2] / length])
    }
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn sweep_of(start: f64, end: f64) -> f64 {
    let sweep = (end - start).rem_euclid(std::f64::consts::TAU);
    if sweep <= 1e-12 {
        std::f64::consts::TAU
    } else {
        sweep
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::features::NamedView;
    use crate::frames::ViewFrame;

    #[test]
    fn a_face_on_full_circle_is_a_circle_and_a_partial_sweep_is_an_arc() {
        let frame = ViewFrame::named(NamedView::Front);
        let full = circle_geometry(
            frame,
            0,
            [0.0, 0.0, 0.0],
            5.0,
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
            0.0,
            std::f64::consts::TAU,
            &AnchorRole::Whole,
        )
        .geometry
        .expect("the circle geometry");
        assert_eq!(full.class, AnchorClass::Circle);
        assert!(full.circle.is_some());
        assert_eq!(full.arc_span, None);

        let arc = circle_geometry(
            frame,
            0,
            [0.0, 0.0, 0.0],
            5.0,
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
            0.0,
            std::f64::consts::FRAC_PI_2,
            &AnchorRole::Whole,
        )
        .geometry
        .expect("the arc geometry");
        assert_eq!(arc.class, AnchorClass::Arc);
        assert!(arc.circle.is_some());
        let (start, end) = arc.arc_span.expect("an arc span");
        assert!((start - 0.0).abs() < 1e-12, "{start}");
        assert!((end - std::f64::consts::FRAC_PI_2).abs() < 1e-12, "{end}");
    }

    #[test]
    fn a_reversed_axis_arc_span_stays_counter_clockwise_in_view_2d() {
        // The fillet arc in a front view has its axis pointing away from the
        // viewer, so its parameter sweep runs clockwise on the sheet.
        let frame = ViewFrame::named(NamedView::Front);
        let arc = circle_geometry(
            frame,
            0,
            [0.0, 0.0, 0.0],
            5.0,
            [0.0, 0.0, -1.0],
            [0.0, -1.0, 0.0],
            0.0,
            std::f64::consts::FRAC_PI_2,
            &AnchorRole::Whole,
        )
        .geometry
        .expect("the arc geometry");
        let (start, end) = arc.arc_span.expect("an arc span");
        assert!((start - std::f64::consts::PI).abs() < 1e-12, "{start}");
        assert!((end - 1.5 * std::f64::consts::PI).abs() < 1e-12, "{end}");
    }
}

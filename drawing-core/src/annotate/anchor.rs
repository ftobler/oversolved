//! Resolving one stored anchor to its view geometry (the projected 2D the
//! draw step places) and its model-space twin (the 3D a value is taken from).

use serde::{Deserialize, Serialize};

use crate::doc::features::{Anchor, AnchorRole, Extreme};
use crate::frames::ViewFrame;
use crate::layout;
use crate::projection::{Curve2d, EdgeGeom, Projection, SurfaceFacts, Vec3};
use crate::resolutions::{anchor_state, ResolutionStore};

use super::model::{
    add3, cross, dot, lift_at, line3_between, midpoint3, normalised, projected_direction, scale3,
    Circle3, Depth3, Line3, Model3,
};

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
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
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
    /// A full circle seen obliquely.
    Ellipse,
    /// A partial circle seen obliquely.
    EllipseArc,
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
            Self::EllipseArc => "ellipse_arc",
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
    /// The same anchor in model space, the only input a value reads.
    pub model: Model3,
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

pub(super) fn lookup(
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
                model: Model3::point(vertex.point),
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
            let (point, point3) = match role {
                AnchorRole::Start => (p0, *start),
                AnchorRole::End => (p1, *end),
                _ => (midpoint(p0, p1), midpoint3(*start, *end)),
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
                model: Model3 {
                    point: point3,
                    line: line.and_then(|_| line3_between(*start, *end)),
                    span: Some([*start, *end]),
                    circle: None,
                    depth: Depth3::Known,
                },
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
        if let (Some(span), Some(span3)) = (
            edge_on_span(frame, center, radius, axis),
            edge_on_span3(frame, center, radius, axis),
        ) {
            let (point, point3) = match role {
                AnchorRole::Start => (span[0], span3[0]),
                AnchorRole::End => (span[1], span3[1]),
                _ => (centre, center),
            };
            let line = line_between(span[0], span[1]);
            return AnchorAnswer::resolved(AnchorGeometry {
                point,
                line,
                circle: None,
                arc_span: None,
                span: Some(span),
                axis: Some(axis),
                body,
                face: None,
                class: AnchorClass::Line,
                model: Model3 {
                    point: point3,
                    line: line.and_then(|_| line3_between(span3[0], span3[1])),
                    span: Some(span3),
                    circle: None,
                    depth: Depth3::Known,
                },
            });
        }
    }
    let y_axis = normalised(cross(axis, x_axis)).unwrap_or([0.0, 1.0, 0.0]);
    let point3_on = |angle: f64| {
        let (sin, cos) = angle.sin_cos();
        [
            center[0] + radius * (cos * x_axis[0] + sin * y_axis[0]),
            center[1] + radius * (cos * x_axis[1] + sin * y_axis[1]),
            center[2] + radius * (cos * x_axis[2] + sin * y_axis[2]),
        ]
    };
    let point_on = |angle: f64| project(frame, point3_on(angle));
    let sweep = sweep_of(angle_start, angle_end);
    let point3 = match role {
        AnchorRole::Start => point3_on(angle_start),
        AnchorRole::End => point3_on(angle_end),
        AnchorRole::Mid => point3_on(angle_start + sweep * 0.5),
        _ => center,
    };
    let point = project(frame, point3);
    let face_on_view = face_on(axis, frame.n);
    let full_turn = sweep >= std::f64::consts::TAU - 1e-9;
    // The projected circle may run clockwise when the edge's axis points away
    // from the viewer, so the span is re-expressed as a view 2D CCW interval.
    // An oblique arc's projection is an ellipse, but its polar angle about the
    // centre still sweeps monotonically, so the same screen-angle span tells
    // a radius leader whether it left the drawn arc and which end its
    // extension grows from.
    let arc_span = if !full_turn {
        let angle_of = |point: [f64; 2]| {
            let radial = [point[0] - centre[0], point[1] - centre[1]];
            radial[1].atan2(radial[0])
        };
        let u = projected_direction(frame, x_axis);
        let v = projected_direction(frame, y_axis);
        let det = u[0] * v[1] - u[1] * v[0];
        if det.abs() <= 1e-12 {
            None
        } else {
            let ccw = det > 0.0;
            let (from, to) = if ccw {
                (point_on(angle_start), point_on(angle_end))
            } else {
                (point_on(angle_end), point_on(angle_start))
            };
            let start = angle_of(from).rem_euclid(std::f64::consts::TAU);
            let end = angle_of(to).rem_euclid(std::f64::consts::TAU);
            Some((
                start,
                start + (end - start).rem_euclid(std::f64::consts::TAU),
            ))
        }
    } else {
        None
    };
    let class = if !face_on_view {
        if full_turn {
            AnchorClass::Ellipse
        } else {
            AnchorClass::EllipseArc
        }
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
        model: Model3 {
            point: point3,
            line: None,
            span: None,
            circle: normalised(axis).map(|axis| Circle3 {
                centre: center,
                radius,
                axis,
            }),
            depth: Depth3::Known,
        },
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

/// The model-space twin of [`edge_on_span`]: the circle's diameter that lies
/// in the view plane, ordered so its projection is that span. `n x axis`
/// projects to the 2D span's perpendicular with the same sign.
fn edge_on_span3(frame: ViewFrame, center: Vec3, radius: f64, axis: Vec3) -> Option<[Vec3; 2]> {
    let across = normalised(cross(frame.n, axis))?;
    Some([
        add3(center, scale3(across, -radius)),
        add3(center, scale3(across, radius)),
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
            // A cylinder's ruling is exact at any lean; a cone's offset circle
            // point lies on its silhouette only with the axis in the view plane.
            let exact = matches!(
                projection.faces[face_index].facts,
                SurfaceFacts::Cylinder { .. }
            ) || edge_on(*face_axis, frame.n);
            return silhouette(
                frame, face_body, face_index, *origin, *face_axis, *radius, extreme, exact,
            );
        }
    }
    let facts = &projection.faces[face_index].facts;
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
        let point = curve_extreme(curve, extreme);
        let line = match curve {
            Curve2d::Line { p0, p1 } => line_between(*p0, *p1),
            _ => None,
        };
        let span = match curve {
            Curve2d::Line { p0, p1 } => Some([*p0, *p1]),
            _ => None,
        };
        let lift = |p: [f64; 2]| outline_point3(frame, facts, p);
        let point3 = lift(point);
        let span3 = span.map(|[p0, p1]| [lift(p0), lift(p1)]);
        let depth = if point3.is_some() && span3.is_none_or(|[p0, p1]| p0.is_some() && p1.is_some())
        {
            Depth3::Known
        } else {
            Depth3::Unknown
        };
        let flat = |p: [f64; 2], lifted: Option<Vec3>| {
            if depth == Depth3::Known {
                lifted.unwrap_or_else(|| lift_at(frame, p, 0.0))
            } else {
                lift_at(frame, p, 0.0)
            }
        };
        let span3 = span
            .zip(span3)
            .map(|([p0, p1], [q0, q1])| [flat(p0, q0), flat(p1, q1)]);
        return AnchorAnswer::resolved(AnchorGeometry {
            point,
            line,
            circle: None,
            arc_span: None,
            span,
            axis: None,
            body: face_body,
            face: Some(face_index),
            class: AnchorClass::Outline,
            model: Model3 {
                point: flat(point, point3),
                line: line.and(span3).and_then(|[p0, p1]| line3_between(p0, p1)),
                span: span3,
                circle: None,
                depth,
            },
        });
    }
    AnchorAnswer::unresolved("its face has no outline in this view")
}

/// Lift a view point on a face's outline back to model space, or `None` when
/// the outline has no closed-form depth (a freeform face, or a cone or torus
/// leaning out of the view plane). A flat face's outline lies on its plane; a
/// cylinder's on the ruling its projection passes through; a sphere's, and
/// any surface of revolution's with its axis in the view plane, on the plane
/// through the axis facing the viewer.
fn outline_point3(frame: ViewFrame, facts: &SurfaceFacts, point: [f64; 2]) -> Option<Vec3> {
    match facts {
        SurfaceFacts::Flat { centroid, normal } => {
            let denominator = dot(*normal, frame.n);
            if denominator.abs() <= 1e-9 {
                return None;
            }
            let base = lift_at(frame, point, 0.0);
            let depth = (dot(*normal, *centroid) - dot(*normal, base)) / denominator;
            Some(add3(base, scale3(frame.n, depth)))
        }
        SurfaceFacts::Cylinder {
            origin,
            axis,
            radius,
        } => {
            let across = normalised(cross(frame.n, *axis))?;
            let projected = projected_direction(frame, *axis);
            let length2 = projected[0] * projected[0] + projected[1] * projected[1];
            if length2 <= 1e-12 {
                return None;
            }
            let mut best: Option<(f64, Vec3)> = None;
            for sign in [-1.0, 1.0] {
                let base = add3(*origin, scale3(across, sign * radius));
                let base2 = project(frame, base);
                let offset = [point[0] - base2[0], point[1] - base2[1]];
                let t = (offset[0] * projected[0] + offset[1] * projected[1]) / length2;
                let miss = (offset[0] - t * projected[0]).hypot(offset[1] - t * projected[1]);
                if best.is_none_or(|(seen, _)| miss < seen) {
                    best = Some((miss, add3(base, scale3(*axis, t))));
                }
            }
            best.map(|(_, point)| point)
        }
        SurfaceFacts::Sphere { origin, .. } => Some(lift_at(frame, point, dot(*origin, frame.n))),
        SurfaceFacts::Cone { origin, axis, .. } | SurfaceFacts::Torus { origin, axis, .. } => {
            edge_on(*axis, frame.n).then(|| lift_at(frame, point, dot(*origin, frame.n)))
        }
        SurfaceFacts::Freeform { .. } => None,
    }
}

#[allow(clippy::too_many_arguments)]
fn silhouette(
    frame: ViewFrame,
    body: u32,
    face_index: usize,
    origin: Vec3,
    axis: Vec3,
    radius: f64,
    extreme: Extreme,
    exact: bool,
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
    // `n x axis` projects onto the 2D perpendicular with the same sign, so
    // the same signed offset lands on the ruling that draws as this extreme.
    let ruling = normalised(cross(frame.n, axis))
        .filter(|_| exact)
        .map(|across| add3(origin, scale3(across, sign * radius)));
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
        model: Model3 {
            point: ruling.unwrap_or_else(|| lift_at(frame, point, 0.0)),
            line: None,
            span: None,
            circle: None,
            depth: if ruling.is_some() {
                Depth3::Known
            } else {
                Depth3::Unknown
            },
        },
    })
}

/// A section cut curve: the region loop edges of one source face. A face cut
/// into several pieces is ambiguous until an extreme names which one, the
/// outline rule of step 8. An assembly section names the instance it means.
pub(crate) fn section_edge(
    projection: &Projection,
    frame: ViewFrame,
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
    let line = match chosen {
        Curve2d::Line { p0, p1 } => line_between(*p0, *p1),
        _ => None,
    };
    let circle = match chosen {
        Curve2d::Arc { center, radius, .. } => Some(Circle2 {
            centre: *center,
            radius: *radius,
        }),
        _ => None,
    };
    let span = match chosen {
        Curve2d::Line { p0, p1 } => Some([*p0, *p1]),
        _ => None,
    };
    // A cut curve lies in the cut plane, which faces this view square on. Its
    // depth is that plane's, known to the section request and not to the
    // projection, so the value step places it (`Model3::place_at_depth`).
    let lift = |p: [f64; 2]| lift_at(frame, p, 0.0);
    let span3 = span.map(|[p0, p1]| [lift(p0), lift(p1)]);
    let model = Model3 {
        point: lift(point),
        line: line.and(span3).and_then(|[p0, p1]| line3_between(p0, p1)),
        span: span3,
        circle: circle.map(|circle| Circle3 {
            centre: lift(circle.centre),
            radius: circle.radius,
            axis: frame.n,
        }),
        depth: Depth3::OnCutPlane,
    };
    AnchorAnswer::resolved(AnchorGeometry {
        point,
        line,
        circle,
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
        span,
        axis: None,
        body: face_body,
        face: Some(face_index),
        class: AnchorClass::SectionEdge,
        model,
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
    let line = normalised2(direction).map(|dir| Line2 {
        point: project(frame, origin),
        dir,
    });
    Some(AnchorAnswer::resolved(AnchorGeometry {
        point: project(frame, origin),
        line,
        circle: None,
        arc_span: None,
        span: None,
        axis: Some(axis),
        body: face.body,
        face: Some(face_index),
        class: AnchorClass::Axis,
        model: Model3 {
            point: origin,
            line: line
                .and(normalised(axis))
                .map(|dir| Line3 { point: origin, dir }),
            span: None,
            circle: None,
            depth: Depth3::Known,
        },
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

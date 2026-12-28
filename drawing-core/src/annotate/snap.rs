//! Paper-grid, alignment and centre snapping for a dimension's text point.
//!
//! The rule is pure geometry over already measured dimensions: the engine
//! builds one `SnapGeometry` per drawn dimension from the current document and
//! calls `snap_text` with the proposed sheet point. Two axes snap
//! independently: the offset (across the dimension line: grid or alignment)
//! and the station along it (the centre between a linear dimension's anchors,
//! or an angle's bisector). A snap only changes the `text_at` the editor
//! writes; MCP and headless mutations keep taking exact numbers.

use serde::Serialize;

use crate::doc::features::DimensionDef;
use crate::layout::Placement;

use super::draw::{outermost_anchor, skew_offset, two_points_axes};
use super::label::wrap_half_turn;
use super::value::{angle_sector, held_sector, Measurement};
use super::{DimensionContext, DimensionStatus};

/// The spacing of the paper grid in sheet millimetres.
pub const SNAP_GRID_MM: f64 = 10.0;
/// The half-length of the overlay tick drawn for a grid snap.
const GUIDE_TICK_HALF_MM: f64 = 2.0;
/// Two dimension lines with parallel normals within this cross product are
/// aligned candidates.
const PARALLEL_TOL: f64 = 1e-6;
/// Two radial-angle dimensions share a vertex within this sheet millimetre
/// distance.
const SAME_VERTEX_MM: f64 = 1e-6;

/// A proposed text point in sheet millimetres and the soft snap tolerance
/// converted from eight screen pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct SnapRequest {
    pub at: [f64; 2],
    pub tol_mm: f64,
}

/// What snapped the offset axis: the paper grid (a non-zero multiple of
/// `SNAP_GRID_MM` from the outermost anchor) or the named aligned dimension.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SnapKind {
    Grid,
    Align { other: String },
}

/// The snapped text point and, per axis, what snapped it with its overlay
/// guide segment in sheet millimetres. `kind` and `guide` belong to the
/// offset axis; `centre_guide` is present exactly when the along axis snapped
/// to the dimension's centre.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SnapResult {
    pub at: [f64; 2],
    pub kind: Option<SnapKind>,
    pub guide: Option<[[f64; 2]; 2]>,
    pub centre_guide: Option<[[f64; 2]; 2]>,
}

impl SnapResult {
    pub fn free(at: [f64; 2]) -> Self {
        Self {
            at,
            kind: None,
            guide: None,
            centre_guide: None,
        }
    }
}

/// Which offset rule a measured dimension snaps by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SnapGeometryKind {
    Linear,
    Circle,
    Angle,
}

/// One measured dimension's sheet-space geometry for snapping.
#[derive(Clone, Debug, PartialEq)]
pub struct SnapGeometry {
    pub id: String,
    pub kind: SnapGeometryKind,
    /// The linear family's anchor points in sheet millimetres.
    pub anchors: Vec<[f64; 2]>,
    /// The unit dimension line direction of a linear family dimension.
    pub along: [f64; 2],
    /// The unit direction its text offsets in: the extension lines'
    /// direction, perpendicular to `along` except in an axonometric view.
    pub normal: [f64; 2],
    /// The axonometric candidates `normal` is picked from for the current
    /// text point; empty when the normal is the perpendicular.
    pub extensions: Vec<[f64; 2]>,
    /// Halfway between a `TwoPoints` dimension's anchors: the station along
    /// the line its text centres on. `None` for parallel lines, whose
    /// dimension line slides with the text and has no fixed extent, and for a
    /// point-to-line distance (see its builder).
    pub midpoint: Option<[f64; 2]>,
    pub centre: Option<[f64; 2]>,
    pub radius: Option<f64>,
    pub vertex: Option<[f64; 2]>,
    /// An angle's two line directions in sheet space; the sector holding the
    /// text, and with it the bisector, is picked from them per request.
    pub rays: Vec<[f64; 2]>,
    /// The angle keeps its wedge: `rays` are the wedge's own, and its text
    /// centres only there and in the wedge opposite.
    pub held: bool,
    /// The current signed offset of the dimension line (linear), the leader's
    /// reach beyond the circle (circle) or the arc radius (angle).
    pub offset: f64,
    /// The current text point in sheet millimetres.
    pub text: [f64; 2],
}

impl SnapGeometry {
    /// Refresh the text point and its derived offset while keeping the
    /// measured anchors, normal, centre, radius and vertex cached.
    pub(crate) fn at_text(&self, text: [f64; 2]) -> Self {
        let mut next = self.clone();
        next.text = text;
        if next.kind == SnapGeometryKind::Linear && !next.extensions.is_empty() {
            // An axonometric extension follows the text, as the draw step does.
            if let [pa, pb] = next.anchors[..] {
                let (_, normal) = two_points_axes(pa, pb, Some(next.along), &next.extensions, text);
                next.normal = normal;
            }
        }
        if let Some(offset) = offset_at(&next, text) {
            next.offset = offset;
        }
        next
    }
}

/// Measure one dimension and build its snap geometry, or `None` when it is not
/// `ok` or its measurement has no grid rule.
pub(crate) fn dimension_geometry(context: &DimensionContext<'_>) -> Option<SnapGeometry> {
    let value = super::value::measure(context);
    if value.status != DimensionStatus::Ok {
        return None;
    }
    geometry_from_measurement(
        context.id,
        context.def,
        value.measurement.as_ref()?,
        context.placement,
    )
}

/// Turn one measurement into sheet-space snap geometry. The anchor points go
/// through `Placement::model_to_sheet` exactly as the draw step does, so the
/// snap and the drawn dimension share a normal and an outermost anchor.
pub(crate) fn geometry_from_measurement(
    id: &str,
    def: &DimensionDef,
    measurement: &Measurement,
    placement: &Placement,
) -> Option<SnapGeometry> {
    let text = placement.to_sheet(def.text_at);
    match measurement {
        Measurement::TwoPoints {
            a,
            b,
            direction,
            extensions,
        } => {
            let pa = placement.model_to_sheet(*a);
            let pb = placement.model_to_sheet(*b);
            let (along, normal) = two_points_axes(pa, pb, *direction, extensions, text);
            let mut geometry = linear_geometry(id, vec![pa, pb], along, normal, text);
            geometry.extensions = extensions.clone();
            geometry.midpoint = Some(halfway(pa, pb));
            Some(geometry)
        }
        Measurement::PointLine { point, line } => {
            let p = placement.model_to_sheet(*point);
            let base = placement.model_to_sheet(line.point);
            let dir = unit(line.dir).unwrap_or([1.0, 0.0]);
            let normal = [-dir[1], dir[0]];
            let along = (p[0] - base[0]) * dir[0] + (p[1] - base[1]) * dir[1];
            let foot = [base[0] + dir[0] * along, base[1] + dir[1] * along];
            // The dimension line runs across the gap from the foot to the
            // point and slides along the line, as `Pen::point_line` draws it.
            let mut geometry = linear_geometry(id, vec![p, foot], normal, dir, text);
            geometry.midpoint = Some(halfway(p, foot));
            Some(geometry)
        }
        Measurement::Ellipse { centre, u, v, .. } => {
            // The reach toward the current text stands in for a radius; the
            // offset rule is the circle's.
            let c = placement.model_to_sheet(*centre);
            let scale = placement.scale;
            let direction = unit([text[0] - c[0], text[1] - c[1]]).unwrap_or([1.0, 0.0]);
            let r = super::draw::ellipse_reach(
                [u[0] * scale, u[1] * scale],
                [v[0] * scale, v[1] * scale],
                direction,
            );
            Some(circle_geometry(id, c, r, text))
        }
        Measurement::ParallelLines {
            first,
            first_span,
            second_span,
            ..
        } => {
            // The dimension line runs across the edges; sliding it along the
            // edges follows the text's along-edge station, measured from the
            // outermost span end like the linear family.
            let dir = unit(first.dir).unwrap_or([1.0, 0.0]);
            let across = [-dir[1], dir[0]];
            let mut anchors = Vec::new();
            for span in [*first_span, *second_span].into_iter().flatten() {
                anchors.push(placement.model_to_sheet(span[0]));
                anchors.push(placement.model_to_sheet(span[1]));
            }
            if anchors.is_empty() {
                // A line with no drawn ends has none to measure a grid snap
                // from.
                return None;
            }
            Some(linear_geometry(id, anchors, across, dir, text))
        }
        Measurement::Circle { centre, radius, .. } => {
            let c = placement.model_to_sheet(*centre);
            Some(circle_geometry(id, c, radius * placement.scale, text))
        }
        Measurement::Angle { vertex, r1, r2, .. } => {
            // The draw step reads the rays as sheet directions: a placement
            // only scales and shifts, so the view's directions carry over.
            let v = placement.model_to_sheet(*vertex);
            Some(SnapGeometry {
                vertex: Some(v),
                rays: vec![*r1, *r2],
                held: def.rays.is_some(),
                offset: distance(text, v),
                ..bare_geometry(id, SnapGeometryKind::Angle, text)
            })
        }
    }
}

/// A geometry with no anchors, axes, centre or vertex, for the builders to
/// fill in.
fn bare_geometry(id: &str, kind: SnapGeometryKind, text: [f64; 2]) -> SnapGeometry {
    SnapGeometry {
        id: id.to_string(),
        kind,
        anchors: Vec::new(),
        along: [0.0, 0.0],
        normal: [0.0, 0.0],
        extensions: Vec::new(),
        midpoint: None,
        centre: None,
        radius: None,
        vertex: None,
        rays: Vec::new(),
        held: false,
        offset: 0.0,
        text,
    }
}

fn circle_geometry(id: &str, centre: [f64; 2], radius: f64, text: [f64; 2]) -> SnapGeometry {
    SnapGeometry {
        centre: Some(centre),
        radius: Some(radius),
        offset: distance(text, centre) - radius,
        ..bare_geometry(id, SnapGeometryKind::Circle, text)
    }
}

fn linear_geometry(
    id: &str,
    anchors: Vec<[f64; 2]>,
    along: [f64; 2],
    normal: [f64; 2],
    text: [f64; 2],
) -> SnapGeometry {
    let offset = linear_offset(&anchors, along, normal, text);
    SnapGeometry {
        anchors,
        along,
        normal,
        offset,
        ..bare_geometry(id, SnapGeometryKind::Linear, text)
    }
}

/// Snap a proposed text point against its own geometry and every other drawn
/// dimension on the same sheet. The along axis is settled first (a centre
/// station moves the point only along the dimension line or around the
/// vertex, which keeps its offset), then the offset axis on that point, so
/// each guide is drawn where the text ends up. On the offset axis alignment
/// beats the grid when both are in reach; an axis with nothing within
/// `tol_mm` keeps the request's coordinate.
pub fn snap_text(own: &SnapGeometry, others: &[SnapGeometry], req: SnapRequest) -> SnapResult {
    let free = SnapResult::free(req.at);
    let tol = if req.tol_mm.is_finite() {
        req.tol_mm.max(0.0)
    } else {
        return free;
    };
    let centred = centre_station(own, req.at, tol);
    let at = centred.unwrap_or(req.at);
    let Some(mut result) = snap_offset(own, others, at, tol) else {
        return free;
    };
    if centred.is_some() {
        result.centre_guide = centre_guide(own, result.at);
    }
    result
}

/// The offset axis alone: the point moved across the dimension line onto an
/// aligned dimension or the grid, or left where it is. `None` when the own
/// geometry has no offset to measure.
fn snap_offset(
    own: &SnapGeometry,
    others: &[SnapGeometry],
    at: [f64; 2],
    tol: f64,
) -> Option<SnapResult> {
    let offset = offset_at(own, at)?;
    let mut best: Option<(f64, f64, &SnapGeometry)> = None;
    for other in others {
        if other.id == own.id {
            continue;
        }
        let Some(target) = alignment_target(own, &at, other) else {
            continue;
        };
        if !target_valid(own, target) {
            continue;
        }
        let delta = (target - offset).abs();
        if delta > tol {
            continue;
        }
        let best_improves = match best {
            None => true,
            Some((best_delta, _, best_other)) => {
                delta < best_delta || (delta == best_delta && other.id < best_other.id)
            }
        };
        if best_improves {
            best = Some((delta, target, other));
        }
    }
    if let Some((_, target, other)) = best {
        return Some(SnapResult {
            at: point_for_offset(own, at, target),
            kind: Some(SnapKind::Align {
                other: other.id.clone(),
            }),
            guide: alignment_guide(own, other, at, target, offset),
            centre_guide: None,
        });
    }

    let snapped = grid_offset(offset);
    if target_valid(own, snapped) && (snapped - offset).abs() <= tol {
        return Some(SnapResult {
            at: point_for_offset(own, at, snapped),
            kind: Some(SnapKind::Grid),
            guide: grid_guide(own, at, snapped),
            centre_guide: None,
        });
    }
    Some(SnapResult::free(at))
}

/// The along axis: the request moved onto its dimension's centre station when
/// it lies within `tol` of it, else `None`. A linear text slides along its
/// dimension line to the anchors' midpoint; an angle text turns about the
/// vertex, keeping its radius, onto the bisector of the sector it is in (the
/// tolerance is an arc length at the text radius). Beside a held wedge its
/// value belongs to no sector there, so nothing centres it. A circle's leader
/// direction is the user's choice and never centres.
fn centre_station(own: &SnapGeometry, at: [f64; 2], tol: f64) -> Option<[f64; 2]> {
    match own.kind {
        SnapGeometryKind::Linear => {
            let midpoint = own.midpoint?;
            let station = skew_along(own.along, own.normal, sub(at, midpoint))?;
            (station.abs() <= tol).then(|| {
                [
                    at[0] - own.along[0] * station,
                    at[1] - own.along[1] * station,
                ]
            })
        }
        SnapGeometryKind::Angle => {
            let vertex = own.vertex?;
            let [first, second] = own.rays[..] else {
                return None;
            };
            let toward = sub(at, vertex);
            let radius = distance(at, vertex);
            if radius <= 1e-12 {
                return None;
            }
            let sector = if own.held {
                held_sector(first, second, toward)
            } else {
                angle_sector(first, second, toward)?
            };
            let bisector = sector.from[1].atan2(sector.from[0]) + sector.sweep * 0.5;
            let turn = wrap_half_turn(toward[1].atan2(toward[0]) - bisector);
            if own.held && turn.abs() > sector.sweep * 0.5 {
                return None;
            }
            (turn.abs() * radius <= tol).then(|| {
                [
                    vertex[0] + radius * bisector.cos(),
                    vertex[1] + radius * bisector.sin(),
                ]
            })
        }
        SnapGeometryKind::Circle => None,
    }
}

/// The centre snap's tick: through the snapped text point, across the
/// dimension line along its offset direction (linear) or along the radius
/// (angle).
fn centre_guide(own: &SnapGeometry, at: [f64; 2]) -> Option<[[f64; 2]; 2]> {
    let across = match own.kind {
        SnapGeometryKind::Linear => own.normal,
        SnapGeometryKind::Angle => radial_dir(own.vertex?, at),
        SnapGeometryKind::Circle => return None,
    };
    Some(tick(at, across))
}

/// The along-line coordinate of `vector` in the skew (along, normal) basis:
/// moving a point along `along` changes only this coordinate, never its
/// offset. `None` when the axes are parallel.
fn skew_along(along: [f64; 2], normal: [f64; 2], vector: [f64; 2]) -> Option<f64> {
    let denominator = along[0] * normal[1] - along[1] * normal[0];
    if denominator.abs() <= 1e-12 {
        return None;
    }
    Some((vector[0] * normal[1] - vector[1] * normal[0]) / denominator)
}

/// A circle's snapped radius + target must stay positive: a non-positive
/// distance would put the text at or through the centre and flip its
/// direction.
fn target_valid(geometry: &SnapGeometry, target: f64) -> bool {
    match geometry.kind {
        SnapGeometryKind::Circle => geometry.radius.is_some_and(|radius| radius + target > 0.0),
        SnapGeometryKind::Linear | SnapGeometryKind::Angle => true,
    }
}

fn offset_at(geometry: &SnapGeometry, at: [f64; 2]) -> Option<f64> {
    match geometry.kind {
        SnapGeometryKind::Linear => {
            if geometry.anchors.is_empty() {
                return None;
            }
            Some(linear_offset(
                &geometry.anchors,
                geometry.along,
                geometry.normal,
                at,
            ))
        }
        SnapGeometryKind::Circle => {
            let centre = geometry.centre?;
            let radius = geometry.radius?;
            Some(distance(at, centre) - radius)
        }
        SnapGeometryKind::Angle => {
            let vertex = geometry.vertex?;
            Some(distance(at, vertex))
        }
    }
}

fn linear_offset(anchors: &[[f64; 2]], along: [f64; 2], normal: [f64; 2], text: [f64; 2]) -> f64 {
    let outer = outermost_anchor(anchors, along, normal, text);
    skew_offset(along, normal, [text[0] - outer[0], text[1] - outer[1]])
}

/// The nearest grid offset on the same side, never zero: the first step is
/// the smallest a dimension line may stand off its outermost anchor.
fn grid_offset(offset: f64) -> f64 {
    let sign = if offset < 0.0 { -1.0 } else { 1.0 };
    sign * (offset.abs() / SNAP_GRID_MM).round().max(1.0) * SNAP_GRID_MM
}

fn point_for_offset(geometry: &SnapGeometry, at: [f64; 2], target: f64) -> [f64; 2] {
    match geometry.kind {
        SnapGeometryKind::Linear => {
            let current = linear_offset(&geometry.anchors, geometry.along, geometry.normal, at);
            let shift = target - current;
            [
                at[0] + geometry.normal[0] * shift,
                at[1] + geometry.normal[1] * shift,
            ]
        }
        SnapGeometryKind::Circle => {
            let centre = geometry.centre.unwrap_or(at);
            let radius = geometry.radius.unwrap_or(0.0);
            let dir = radial_dir(centre, at);
            [
                centre[0] + dir[0] * (radius + target),
                centre[1] + dir[1] * (radius + target),
            ]
        }
        SnapGeometryKind::Angle => {
            let vertex = geometry.vertex.unwrap_or(at);
            let dir = radial_dir(vertex, at);
            [vertex[0] + dir[0] * target, vertex[1] + dir[1] * target]
        }
    }
}

fn alignment_target(own: &SnapGeometry, at: &[f64; 2], other: &SnapGeometry) -> Option<f64> {
    match (own.kind, other.kind) {
        (SnapGeometryKind::Linear, SnapGeometryKind::Linear) => {
            // Both the dimension lines and their offset directions must agree:
            // in an axonometric view two parallel lines may offset along
            // different projected axes.
            let cross_of = |a: [f64; 2], b: [f64; 2]| a[0] * b[1] - a[1] * b[0];
            if cross_of(own.normal, other.normal).abs() > PARALLEL_TOL
                || cross_of(own.along, other.along).abs() > PARALLEL_TOL
            {
                return None;
            }
            let own_outer = outermost_anchor(&own.anchors, own.along, own.normal, *at);
            let other_outer =
                outermost_anchor(&other.anchors, other.along, other.normal, other.text);
            let other_line = [
                other_outer[0] + other.normal[0] * other.offset,
                other_outer[1] + other.normal[1] * other.offset,
            ];
            Some(skew_offset(
                own.along,
                own.normal,
                [other_line[0] - own_outer[0], other_line[1] - own_outer[1]],
            ))
        }
        (SnapGeometryKind::Circle, SnapGeometryKind::Circle) => Some(other.offset),
        (SnapGeometryKind::Angle, SnapGeometryKind::Angle) => {
            let own_vertex = own.vertex?;
            let other_vertex = other.vertex?;
            if distance(own_vertex, other_vertex) > SAME_VERTEX_MM {
                return None;
            }
            Some(other.offset)
        }
        _ => None,
    }
}

fn alignment_guide(
    own: &SnapGeometry,
    other: &SnapGeometry,
    at: [f64; 2],
    target: f64,
    current: f64,
) -> Option<[[f64; 2]; 2]> {
    match own.kind {
        SnapGeometryKind::Linear => {
            // Both points sit on the own outer anchor's along-line coordinate:
            // the matched line point is that anchor projected along the normal
            // onto the other line, and the dragged point is the raw pointer
            // line at the same coordinate. The guide is therefore perpendicular
            // to both dimension lines.
            let own_outer = outermost_anchor(&own.anchors, own.along, own.normal, at);
            let matched = [
                own_outer[0] + own.normal[0] * target,
                own_outer[1] + own.normal[1] * target,
            ];
            let dragged = [
                own_outer[0] + own.normal[0] * current,
                own_outer[1] + own.normal[1] * current,
            ];
            Some([matched, dragged])
        }
        SnapGeometryKind::Circle => Some([other.text, point_for_offset(own, at, target)]),
        SnapGeometryKind::Angle => Some([other.text, point_for_offset(own, at, target)]),
    }
}

fn grid_guide(own: &SnapGeometry, at: [f64; 2], target: f64) -> Option<[[f64; 2]; 2]> {
    let (center, tangent) = match own.kind {
        SnapGeometryKind::Linear => {
            if own.anchors.is_empty() {
                return None;
            }
            let outer = outermost_anchor(&own.anchors, own.along, own.normal, at);
            let center = [
                outer[0] + own.normal[0] * target,
                outer[1] + own.normal[1] * target,
            ];
            (center, own.along)
        }
        SnapGeometryKind::Circle => {
            let centre = own.centre?;
            let radius = own.radius?;
            let dir = radial_dir(centre, at);
            let center = [
                centre[0] + dir[0] * (radius + target),
                centre[1] + dir[1] * (radius + target),
            ];
            (center, [-dir[1], dir[0]])
        }
        SnapGeometryKind::Angle => {
            let vertex = own.vertex?;
            let dir = radial_dir(vertex, at);
            let center = [vertex[0] + dir[0] * target, vertex[1] + dir[1] * target];
            (center, [-dir[1], dir[0]])
        }
    };
    Some(tick(center, tangent))
}

/// A guide tick of `GUIDE_TICK_HALF_MM` either side of `center` along the
/// unit `direction`.
fn tick(center: [f64; 2], direction: [f64; 2]) -> [[f64; 2]; 2] {
    [
        [
            center[0] - direction[0] * GUIDE_TICK_HALF_MM,
            center[1] - direction[1] * GUIDE_TICK_HALF_MM,
        ],
        [
            center[0] + direction[0] * GUIDE_TICK_HALF_MM,
            center[1] + direction[1] * GUIDE_TICK_HALF_MM,
        ],
    ]
}

fn halfway(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
}

fn sub(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}

fn radial_dir(origin: [f64; 2], at: [f64; 2]) -> [f64; 2] {
    unit([at[0] - origin[0], at[1] - origin[1]]).unwrap_or([1.0, 0.0])
}

fn unit(vector: [f64; 2]) -> Option<[f64; 2]> {
    let length = (vector[0] * vector[0] + vector[1] * vector[1]).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        None
    } else {
        Some([vector[0] / length, vector[1] / length])
    }
}

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotate::Line2;
    use crate::doc::features::{Anchor, AnchorRole, DimKind};
    use crate::doc::refs::Ref;
    use crate::frames::ViewFrame;
    use crate::style::LineOptions;

    fn close(actual: f64, expected: f64) {
        assert!(
            (actual - expected).abs() <= 1e-9,
            "expected {expected}, got {actual}"
        );
    }

    fn close_point(actual: [f64; 2], expected: [f64; 2]) {
        close(actual[0], expected[0]);
        close(actual[1], expected[1]);
    }

    /// A linear geometry with no centre station, like parallel lines: the
    /// offset-axis cases below stay free of the centre snap.
    fn linear(id: &str, anchors: [[f64; 2]; 2], normal: [f64; 2], text: [f64; 2]) -> SnapGeometry {
        linear_geometry(id, anchors.to_vec(), [normal[1], -normal[0]], normal, text)
    }

    /// A two-anchor linear geometry as `TwoPoints` builds it, centre included.
    fn centred(id: &str, anchors: [[f64; 2]; 2], normal: [f64; 2], text: [f64; 2]) -> SnapGeometry {
        SnapGeometry {
            midpoint: Some(halfway(anchors[0], anchors[1])),
            ..linear(id, anchors, normal, text)
        }
    }

    fn circle(id: &str, centre: [f64; 2], radius: f64, text: [f64; 2]) -> SnapGeometry {
        circle_geometry(id, centre, radius, text)
    }

    fn angle(id: &str, vertex: [f64; 2], rays: Vec<[f64; 2]>, text: [f64; 2]) -> SnapGeometry {
        SnapGeometry {
            vertex: Some(vertex),
            rays,
            offset: distance(text, vertex),
            ..bare_geometry(id, SnapGeometryKind::Angle, text)
        }
    }

    fn polar(vertex: [f64; 2], radius: f64, degrees: f64) -> [f64; 2] {
        let turn = degrees.to_radians();
        [
            vertex[0] + radius * turn.cos(),
            vertex[1] + radius * turn.sin(),
        ]
    }

    fn def(kind: DimKind, text_at: [f64; 2]) -> DimensionDef {
        DimensionDef {
            view: Ref::new("v1"),
            kind,
            along: (kind == DimKind::Linear).then_some([1.0, 0.0, 0.0]),
            rays: None,
            space: None,
            a: Anchor {
                r#ref: "q".to_string(),
                role: AnchorRole::Vertex,
                instance: None,
            },
            b: None,
            text_at,
            text: None,
            precision: None,
            tolerance: None,
            last: None,
        }
    }

    fn placement(at: [f64; 2], scale: f64, origin: [f64; 2]) -> Placement {
        Placement {
            id: "v1".to_string(),
            projection_view: "v1".to_string(),
            sheet: "s1".to_string(),
            source: crate::doc::features::SourceRef {
                doc_id: "part-demo".to_string(),
                kind: crate::doc::features::SourceKind::Part,
            },
            frame: ViewFrame::named(crate::doc::features::NamedView::Front),
            at,
            scale,
            box_centre: [0.0, 0.0],
            box_size: [10.0, 10.0],
            origin_on_sheet: origin,
            options: LineOptions::default(),
            algo: crate::doc::features::HlrAlgo::Exact,
            bodies: None,
            instances: None,
        }
    }

    fn parallel_lines(
        first_span: Option<[[f64; 2]; 2]>,
        second_span: Option<[[f64; 2]; 2]>,
    ) -> Measurement {
        Measurement::ParallelLines {
            first: Line2 {
                point: [3.0, 0.0],
                dir: [1.0, 0.0],
            },
            second: Line2 {
                point: [33.0, 35.0],
                dir: [1.0, 0.0],
            },
            first_span,
            second_span,
        }
    }

    #[test]
    fn a_linear_text_snaps_to_the_grid_from_the_outermost_anchor() {
        let own = linear("d1", [[10.0, 0.0], [10.0, 3.0]], [0.0, 1.0], [10.0, 12.6]);
        let snapped = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, 12.6],
                tol_mm: 1.0,
            },
        );
        close_point(snapped.at, [10.0, 13.0]);
        assert_eq!(snapped.kind, Some(SnapKind::Grid));
        let guide = snapped.guide.expect("a grid tick");
        assert_eq!(guide.len(), 2);
        close((guide[0][1] + guide[1][1]) * 0.5, 13.0);
        assert_eq!(snapped.centre_guide, None);

        let free = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, 11.2],
                tol_mm: 1.0,
            },
        );
        assert_eq!(free, SnapResult::free([10.0, 11.2]));
    }

    #[test]
    fn the_grid_steps_by_ten_millimetres() {
        // Offsets from the top anchor at y 3, each within the 3 mm tolerance
        // of the nearest multiple of ten.
        let own = linear("d1", [[10.0, 0.0], [10.0, 3.0]], [0.0, 1.0], [10.0, 3.0]);
        for (offset, expected) in [
            (7.5, 10.0),
            (12.0, 10.0),
            (18.0, 20.0),
            (22.5, 20.0),
            (28.0, 30.0),
        ] {
            let at = [10.0, 3.0 + offset];
            let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 3.0 });
            assert_eq!(snapped.kind, Some(SnapKind::Grid), "offset {offset}");
            close(snapped.at[1], 3.0 + expected);
        }
        // Halfway between two lines is out of reach of both.
        let between = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, 18.0],
                tol_mm: 1.0,
            },
        );
        assert_eq!(between.kind, None);
        assert_eq!(SNAP_GRID_MM, 10.0);
    }

    #[test]
    fn below_the_part_the_offset_is_measured_from_y_zero_downward() {
        let own = linear("d1", [[10.0, 0.0], [10.0, 3.0]], [0.0, 1.0], [10.0, -11.4]);
        let snapped = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, -11.4],
                tol_mm: 3.0,
            },
        );
        close_point(snapped.at, [10.0, -10.0]);
        assert_eq!(snapped.kind, Some(SnapKind::Grid));
    }

    #[test]
    fn a_grid_snap_never_lands_on_zero() {
        let own = linear("d1", [[10.0, 0.0], [10.0, 0.0]], [0.0, 1.0], [10.0, 2.4]);
        // Close to the anchor the only grid line is the first step, out of
        // reach: the text stays free rather than dropping onto the anchor.
        let near = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, 2.4],
                tol_mm: 3.0,
            },
        );
        assert_eq!(near, SnapResult::free([10.0, 2.4]));
        let snapped = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, 7.4],
                tol_mm: 3.0,
            },
        );
        close_point(snapped.at, [10.0, 10.0]);
        assert_eq!(snapped.kind, Some(SnapKind::Grid));
    }

    #[test]
    fn an_aligned_dimension_snaps_along_its_rotated_normal_only() {
        let root = std::f64::consts::FRAC_1_SQRT_2;
        let normal = [-root, root];
        let along = [root, root];
        let at = [
            normal[0] * 9.6 + along[0] * 3.2,
            normal[1] * 9.6 + along[1] * 3.2,
        ];
        let own = linear("d1", [[0.0, 0.0], [1.0, 1.0]], normal, at);
        let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        assert_eq!(snapped.kind, Some(SnapKind::Grid));
        close(snapped.at[0] * along[0] + snapped.at[1] * along[1], 3.2);
        close(snapped.at[0] * normal[0] + snapped.at[1] * normal[1], 10.0);
    }

    #[test]
    fn a_circle_snaps_its_reach_and_keeps_its_direction() {
        let dir = [0.6, 0.8];
        let at = [dir[0] * 17.3, dir[1] * 17.3];
        let own = circle("d1", [0.0, 0.0], 10.0, at);
        let ten = snap_text(&own, &[], SnapRequest { at, tol_mm: 3.0 });
        assert_eq!(ten.kind, Some(SnapKind::Grid));
        close_point(ten.at, [dir[0] * 20.0, dir[1] * 20.0]);
        let free = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        assert_eq!(free.kind, None);

        let farther = [dir[0] * 27.6, dir[1] * 27.6];
        let twenty = snap_text(
            &own,
            &[],
            SnapRequest {
                at: farther,
                tol_mm: 3.0,
            },
        );
        assert_eq!(twenty.kind, Some(SnapKind::Grid));
        close_point(twenty.at, [dir[0] * 30.0, dir[1] * 30.0]);
    }

    #[test]
    fn an_angle_snaps_its_radius() {
        let vertex = [5.0, 6.0];
        let at = [vertex[0] + 19.0, vertex[1]];
        let own = angle("d1", vertex, Vec::new(), at);
        let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        assert_eq!(snapped.kind, Some(SnapKind::Grid));
        close_point(snapped.at, [vertex[0] + 20.0, vertex[1]]);
    }

    #[test]
    fn a_parallel_dimension_aligns_and_beats_the_grid() {
        let own = linear("own", [[10.0, 0.0], [10.0, 3.0]], [0.0, 1.0], [10.0, 18.0]);
        let other = linear(
            "other",
            [[40.0, 0.0], [40.0, 3.0]],
            [0.0, 1.0],
            [40.0, 17.5],
        );
        let snapped = snap_text(
            &own,
            &[other],
            SnapRequest {
                at: [10.0, 18.0],
                tol_mm: 1.0,
            },
        );
        close_point(snapped.at, [10.0, 17.5]);
        assert_eq!(
            snapped.kind,
            Some(SnapKind::Align {
                other: "other".to_string()
            })
        );
        assert!(snapped.guide.is_some());

        // A perpendicular dimension never attracts.
        let vertical = linear(
            "vertical",
            [[50.0, 0.0], [50.0, 30.0]],
            [1.0, 0.0],
            [67.0, 10.0],
        );
        let not_aligned = snap_text(
            &own,
            &[vertical],
            SnapRequest {
                at: [10.0, 12.9],
                tol_mm: 1.0,
            },
        );
        assert_eq!(not_aligned.kind, Some(SnapKind::Grid));
    }

    #[test]
    fn two_angles_on_one_vertex_share_a_radius_but_another_vertex_does_not() {
        let own = angle("own", [0.0, 0.0], Vec::new(), [19.5, 0.0]);
        let same = angle("same", [0.0, 0.0], Vec::new(), [0.0, 19.0]);
        let snapped = snap_text(
            &own,
            std::slice::from_ref(&same),
            SnapRequest {
                at: [19.5, 0.0],
                tol_mm: 1.0,
            },
        );
        assert_eq!(
            snapped.kind,
            Some(SnapKind::Align {
                other: "same".to_string()
            })
        );
        close(snapped.at[0], 19.0);

        let other_vertex = angle("same", [50.0, 0.0], Vec::new(), [50.0 + 19.0, 0.0]);
        let not_aligned = snap_text(
            &own,
            &[other_vertex],
            SnapRequest {
                at: [19.5, 0.0],
                tol_mm: 1.0,
            },
        );
        assert_eq!(not_aligned.kind, Some(SnapKind::Grid));
    }

    #[test]
    fn nothing_in_reach_returns_the_request_point() {
        let own = centred("d1", [[10.0, 0.0], [10.0, 3.0]], [0.0, 1.0], [10.4, 19.5]);
        let at = [10.4, 19.5];
        let free = snap_text(&own, &[], SnapRequest { at, tol_mm: 0.2 });
        assert_eq!(free, SnapResult::free(at));
    }

    #[test]
    fn geometry_from_measurement_uses_sheet_anchors_and_scaled_radius() {
        let placed = placement([10.0, 20.0], 2.0, [10.0, 20.0]);
        let extent = geometry_from_measurement(
            "line",
            &def(DimKind::Linear, [20.0, 30.0]),
            &Measurement::TwoPoints {
                a: [0.0, 0.0],
                b: [10.0, 5.0],
                direction: Some([1.0, 0.0]),
                extensions: Vec::new(),
            },
            &placed,
        )
        .expect("an extent geometry");
        assert_eq!(extent.kind, SnapGeometryKind::Linear);
        close_point(extent.anchors[0], [10.0, 20.0]);
        close_point(extent.anchors[1], [30.0, 30.0]);
        close_point(extent.normal, [0.0, 1.0]);
        close(extent.offset, 20.0);
        close_point(extent.midpoint.expect("a centre station"), [20.0, 25.0]);

        let point_line = geometry_from_measurement(
            "point",
            &def(DimKind::Aligned, [20.0, 30.0]),
            &Measurement::PointLine {
                point: [0.0, 7.0],
                line: Line2 {
                    point: [-3.0, 0.0],
                    dir: [1.0, 0.0],
                },
            },
            &placed,
        )
        .expect("a point-line geometry");
        assert_eq!(point_line.kind, SnapGeometryKind::Linear);
        close_point(point_line.anchors[0], [10.0, 34.0]);
        close_point(point_line.anchors[1], [10.0, 20.0]);
        // The dimension line runs across the gap and slides along the edge.
        close_point(point_line.along, [0.0, 1.0]);
        close_point(point_line.normal, [1.0, 0.0]);
        close(point_line.offset, 20.0);
        close_point(point_line.midpoint.expect("a centre station"), [10.0, 27.0]);

        let origin = placement([0.0, 0.0], 2.0, [0.0, 0.0]);
        let circle = geometry_from_measurement(
            "circle",
            &def(DimKind::Radius, [20.0, 4.0]),
            &Measurement::Circle {
                centre: [1.0, 2.0],
                radius: 5.0,
                diameter: false,
                span: None,
            },
            &origin,
        )
        .expect("a circle geometry");
        assert_eq!(circle.kind, SnapGeometryKind::Circle);
        close_point(circle.centre.expect("centre"), [2.0, 4.0]);
        close(circle.radius.expect("radius"), 10.0);
        close(circle.offset, 8.0);
        assert_eq!(circle.midpoint, None);

        let angle = geometry_from_measurement(
            "angle",
            &def(DimKind::Angle, [12.0, 4.0]),
            &Measurement::Angle {
                vertex: [1.0, 2.0],
                r1: [1.0, 0.0],
                r2: [0.0, 1.0],
                sweep: std::f64::consts::FRAC_PI_2,
                r1_span: None,
                r2_span: None,
            },
            &origin,
        )
        .expect("an angle geometry");
        assert_eq!(angle.kind, SnapGeometryKind::Angle);
        close_point(angle.vertex.expect("vertex"), [2.0, 4.0]);
        close(angle.offset, 10.0);
        assert_eq!(angle.rays, vec![[1.0, 0.0], [0.0, 1.0]]);
    }

    #[test]
    fn the_first_grid_step_never_rounds_to_zero() {
        for (offset, expected) in [(0.1, 10.0), (-0.1, -10.0), (5.0, 10.0), (-5.0, -10.0)] {
            let own = linear("d1", [[0.0, 0.0], [0.0, 0.0]], [0.0, 1.0], [0.0, offset]);
            let at = [0.0, offset];
            let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 10.0 });
            assert_eq!(snapped.kind, Some(SnapKind::Grid));
            close(snapped.at[1], expected);
        }
    }

    #[test]
    fn parallel_lines_grid_snap_from_the_outermost_edge_end() {
        let origin = placement([0.0, 0.0], 1.0, [0.0, 0.0]);
        let geometry = geometry_from_measurement(
            "parallel",
            &def(DimKind::Aligned, [-9.4, 17.5]),
            &parallel_lines(
                Some([[3.0, 0.0], [13.0, 0.0]]),
                Some([[33.0, 35.0], [53.0, 35.0]]),
            ),
            &origin,
        )
        .expect("parallel lines carry snap geometry");
        assert_eq!(geometry.kind, SnapGeometryKind::Linear);
        assert_eq!(geometry.anchors.len(), 4);
        let snapped = snap_text(
            &geometry,
            &[],
            SnapRequest {
                at: [-9.4, 17.5],
                tol_mm: 3.0,
            },
        );
        assert_eq!(snapped.kind, Some(SnapKind::Grid));
        close_point(snapped.at, [-7.0, 17.5]);

        let infinite = geometry_from_measurement(
            "axes",
            &def(DimKind::Aligned, [0.0, 10.0]),
            &Measurement::ParallelLines {
                first: Line2 {
                    point: [0.0, 0.0],
                    dir: [1.0, 0.0],
                },
                second: Line2 {
                    point: [0.0, 5.0],
                    dir: [1.0, 0.0],
                },
                first_span: None,
                second_span: None,
            },
            &origin,
        );
        assert!(
            infinite.is_none(),
            "lines with no visible extent stay unsnapped"
        );
    }

    #[test]
    fn an_alignment_guide_is_perpendicular_across_the_lines() {
        let own = linear("own", [[10.0, 0.0], [10.0, 3.0]], [0.0, 1.0], [10.0, 18.0]);
        let other = linear(
            "other",
            [[40.0, 0.0], [40.0, 3.0]],
            [0.0, 1.0],
            [40.0, 17.5],
        );
        let snapped = snap_text(
            &own,
            &[other],
            SnapRequest {
                at: [10.0, 18.0],
                tol_mm: 1.0,
            },
        );
        let guide = snapped.guide.expect("an alignment guide");
        close_point(guide[0], [10.0, 17.5]);
        close_point(guide[1], [10.0, 18.0]);
        // Same along-line coordinate; the segment is normal to both lines.
        close(guide[0][0], guide[1][0]);
    }

    #[test]
    fn a_circle_snap_never_crosses_the_centre() {
        let at = [-1.0, 0.0];
        let own = circle("d1", [0.0, 0.0], 3.0, at);
        let free = snap_text(&own, &[], SnapRequest { at, tol_mm: 4.0 });
        assert_eq!(free, SnapResult::free(at));

        let too_far = circle("d2", [50.0, 0.0], 10.0, [45.0, 0.0]);
        let aligned = snap_text(&own, &[too_far], SnapRequest { at, tol_mm: 4.0 });
        assert_eq!(aligned.kind, None);
    }

    #[test]
    fn two_radial_dimensions_share_a_reach() {
        let own = circle("own", [0.0, 0.0], 10.0, [17.5, 0.0]);
        let other = circle("other", [50.0, 0.0], 20.0, [78.0, 0.0]);
        let snapped = snap_text(
            &own,
            &[other],
            SnapRequest {
                at: [17.5, 0.0],
                tol_mm: 1.0,
            },
        );
        assert_eq!(
            snapped.kind,
            Some(SnapKind::Align {
                other: "other".to_string()
            })
        );
        close_point(snapped.at, [18.0, 0.0]);
    }

    #[test]
    fn a_linear_text_snaps_to_the_centre_between_its_anchors() {
        let anchors = [[0.0, 0.0], [28.2, 0.0]];
        let own = centred("d1", anchors, [0.0, 1.0], [13.5, 15.0]);
        let snapped = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [13.5, 15.0],
                tol_mm: 1.0,
            },
        );
        // Offset 15 is 5 from either grid line: only the along axis snaps.
        close_point(snapped.at, [14.1, 15.0]);
        assert_eq!(snapped.kind, None);
        assert_eq!(snapped.guide, None);
        let tick = snapped.centre_guide.expect("a centre tick");
        close_point(tick[0], [14.1, 13.0]);
        close_point(tick[1], [14.1, 17.0]);

        let off_centre = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [5.0, 15.0],
                tol_mm: 1.0,
            },
        );
        assert_eq!(off_centre, SnapResult::free([5.0, 15.0]));
    }

    #[test]
    fn a_point_to_line_text_snaps_to_the_centre_between_the_point_and_its_foot() {
        let at = [15.0, 6.0];
        let own = geometry_from_measurement(
            "d1",
            &def(DimKind::Aligned, at),
            &Measurement::PointLine {
                point: [0.0, 13.0],
                line: Line2 {
                    point: [-4.0, 0.0],
                    dir: [1.0, 0.0],
                },
            },
            &placement([0.0, 0.0], 1.0, [0.0, 0.0]),
        )
        .expect("a point-line geometry");
        let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        // Offset 15 is 5 from either grid line: only the along axis snaps,
        // halfway up the 13 mm gap.
        close_point(snapped.at, [15.0, 6.5]);
        assert!(snapped.centre_guide.is_some(), "a centre tick");
    }

    #[test]
    fn centre_and_grid_snap_together() {
        let own = centred("d1", [[0.0, 0.0], [28.2, 0.0]], [0.0, 1.0], [13.5, 9.6]);
        let snapped = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [13.5, 9.6],
                tol_mm: 1.0,
            },
        );
        close_point(snapped.at, [14.1, 10.0]);
        assert_eq!(snapped.kind, Some(SnapKind::Grid));
        let grid = snapped.guide.expect("a grid tick");
        close(grid[0][1], 10.0);
        close(grid[1][1], 10.0);
        let centre = snapped.centre_guide.expect("a centre tick");
        // The centre tick runs through the final, grid-snapped point.
        close_point(halfway(centre[0], centre[1]), [14.1, 10.0]);
    }

    #[test]
    fn centre_snap_follows_an_aligned_dimension() {
        let root = std::f64::consts::FRAC_1_SQRT_2;
        let along = [root, root];
        let normal = [-root, root];
        let station = 20.0 * std::f64::consts::SQRT_2 * 0.5;
        let at = [
            along[0] * (station + 0.6) + normal[0] * 15.3,
            along[1] * (station + 0.6) + normal[1] * 15.3,
        ];
        let own = centred("d1", [[0.0, 0.0], [20.0, 20.0]], normal, at);
        let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        assert!(snapped.centre_guide.is_some());
        close(snapped.at[0] * along[0] + snapped.at[1] * along[1], station);
        close(snapped.at[0] * normal[0] + snapped.at[1] * normal[1], 15.3);
        // Centred along its own line: sheet x is not the midpoint's x.
        assert!((snapped.at[0] - 10.0).abs() > 1.0);
    }

    #[test]
    fn a_circle_text_never_centre_snaps() {
        // Straight above the centre, where a centre station would be if a
        // circle had one.
        let at = [0.0, 13.0];
        let own = circle("d1", [0.0, 0.0], 10.0, at);
        let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        assert_eq!(snapped, SnapResult::free(at));
    }

    #[test]
    fn parallel_lines_never_centre_snap() {
        let origin = placement([0.0, 0.0], 1.0, [0.0, 0.0]);
        // A single span: two anchors on one edge, its midpoint at y 0.
        let geometry = geometry_from_measurement(
            "parallel",
            &def(DimKind::Aligned, [-15.0, 0.2]),
            &parallel_lines(Some([[3.0, -5.0], [3.0, 5.0]]), None),
            &origin,
        )
        .expect("parallel lines carry snap geometry");
        assert_eq!(geometry.midpoint, None);
        let snapped = snap_text(
            &geometry,
            &[],
            SnapRequest {
                at: [-15.0, 0.2],
                tol_mm: 1.0,
            },
        );
        assert_eq!(snapped.centre_guide, None);
        close(snapped.at[1], 0.2);
    }

    /// Snap an angle text at `degrees` (radius 15.3, tolerance 1 mm) between
    /// lines through the origin at `first` and `second` degrees.
    fn bisect(first: f64, second: f64, degrees: f64) -> SnapResult {
        let ray = |d: f64| [d.to_radians().cos(), d.to_radians().sin()];
        let at = polar([0.0, 0.0], 15.3, degrees);
        let own = angle("d1", [0.0, 0.0], vec![ray(first), ray(second)], at);
        snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 })
    }

    #[test]
    fn a_held_angle_centres_only_in_its_wedge_and_the_one_opposite() {
        // The wedge from 0 to 30 degrees, held; radius 15.3, tolerance 1 mm.
        let ray = |d: f64| polar([0.0, 0.0], 1.0, d);
        let snap = |degrees: f64| {
            let at = polar([0.0, 0.0], 15.3, degrees);
            let own = SnapGeometry {
                held: true,
                ..angle("d1", [0.0, 0.0], vec![ray(0.0), ray(30.0)], at)
            };
            (at, snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 }))
        };
        for (degrees, bisector) in [(16.0, 15.0), (196.0, 195.0)] {
            let (_, snapped) = snap(degrees);
            close_point(snapped.at, polar([0.0, 0.0], 15.3, bisector));
            assert!(snapped.centre_guide.is_some());
        }
        // The two obtuse sectors bisect at 105 and 285 degrees.
        for degrees in [104.0, 105.0, 284.0, 31.0, -1.0] {
            let (at, free) = snap(degrees);
            assert_eq!(free, SnapResult::free(at), "at {degrees}");
        }
        // The stored rays are what holds it.
        let mut stored = def(DimKind::Angle, [12.0, 4.0]);
        let measured = Measurement::Angle {
            vertex: [0.0, 0.0],
            r1: ray(0.0),
            r2: ray(30.0),
            sweep: 30.0_f64.to_radians(),
            r1_span: None,
            r2_span: None,
        };
        let origin = placement([0.0, 0.0], 1.0, [0.0, 0.0]);
        for rays in [None, Some([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])] {
            stored.rays = rays;
            let geometry = geometry_from_measurement("d1", &stored, &measured, &origin)
                .expect("an angle geometry");
            assert_eq!(geometry.held, rays.is_some());
        }
    }

    #[test]
    fn unequal_and_wrapping_sectors_bisect_their_own_wedge() {
        // Lines at 0 and 30 degrees: an acute 30 degree wedge and an obtuse
        // 150 degree one, each with its own bisector.
        close_point(bisect(0.0, 30.0, 16.0).at, polar([0.0, 0.0], 15.3, 15.0));
        close_point(bisect(0.0, 30.0, 104.0).at, polar([0.0, 0.0], 15.3, 105.0));
        close_point(bisect(0.0, 30.0, 196.0).at, polar([0.0, 0.0], 15.3, 195.0));
        // A wedge from -20 to 20 degrees crosses zero: a text just below it
        // still turns up onto 0 degrees.
        close_point(bisect(-20.0, 20.0, -1.5).at, polar([0.0, 0.0], 15.3, 0.0));
        // Near-parallel lines: the 176 degree wedge bisects at 92, and the
        // sliver opposite it at 2.
        close_point(bisect(0.0, 4.0, 91.0).at, polar([0.0, 0.0], 15.3, 92.0));
        close_point(bisect(0.0, 4.0, 2.5).at, polar([0.0, 0.0], 15.3, 2.0));
    }

    #[test]
    fn an_angle_text_snaps_to_the_bisector_of_its_sector() {
        let vertex = [5.0, 6.0];
        let rays = vec![[1.0, 0.0], [0.0, 1.0]];
        // 2 degrees off at radius 15.3 is an arc of about 0.53 mm.
        let at = polar(vertex, 15.3, 43.0);
        let own = angle("d1", vertex, rays.clone(), at);
        let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        close_point(snapped.at, polar(vertex, 15.3, 45.0));
        assert_eq!(snapped.kind, None);
        let tick = snapped.centre_guide.expect("a bisector tick");
        close_point(halfway(tick[0], tick[1]), snapped.at);

        // The neighbouring sector on the other side bisects at 135 degrees.
        let neighbour = polar(vertex, 15.3, 133.0);
        let other_side = snap_text(
            &angle("d1", vertex, rays.clone(), neighbour),
            &[],
            SnapRequest {
                at: neighbour,
                tol_mm: 1.0,
            },
        );
        close_point(other_side.at, polar(vertex, 15.3, 135.0));

        // 15 degrees off is far outside the tolerance.
        let wide = polar(vertex, 15.3, 30.0);
        let free = snap_text(
            &angle("d1", vertex, rays.clone(), wide),
            &[],
            SnapRequest {
                at: wide,
                tol_mm: 1.0,
            },
        );
        assert_eq!(free, SnapResult::free(wide));

        // Radius and bisector together: the grid tick sits on the bisector.
        let both = polar(vertex, 19.6, 44.0);
        let snapped = snap_text(
            &angle("d1", vertex, rays, both),
            &[],
            SnapRequest {
                at: both,
                tol_mm: 1.0,
            },
        );
        close_point(snapped.at, polar(vertex, 20.0, 45.0));
        assert_eq!(snapped.kind, Some(SnapKind::Grid));
        let grid = snapped.guide.expect("a grid tick");
        close_point(halfway(grid[0], grid[1]), polar(vertex, 20.0, 45.0));
        assert!(snapped.centre_guide.is_some());
    }
}

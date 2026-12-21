//! Paper-grid and alignment snapping for a dimension's text point.
//!
//! The rule is pure geometry over already measured dimensions: the engine
//! builds one `SnapGeometry` per drawn dimension from the current document and
//! calls `snap_text` with the proposed sheet point. A snap only changes the
//! `text_at` the editor writes; MCP and headless mutations keep taking exact
//! numbers.

use serde::Serialize;

use crate::doc::features::DimensionDef;
use crate::layout::Placement;

use super::draw::{outermost_anchor, skew_offset, two_points_axes};
use super::value::Measurement;
use super::{DimensionContext, DimensionStatus};

/// The spacing of the paper grid in sheet millimetres.
pub const SNAP_GRID_MM: f64 = 5.0;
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

/// What made a snap active. Grid carries the snapped distance from the
/// outermost anchor in whole millimetres (always a positive multiple of 5, so
/// 10 displays as "10"); align names the matched dimension.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SnapKind {
    Grid { steps: u32 },
    Align { other: String },
}

/// The snapped text point, what snapped it and the overlay guide segment in
/// sheet millimetres.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SnapResult {
    pub at: [f64; 2],
    pub kind: Option<SnapKind>,
    pub guide: Option<[[f64; 2]; 2]>,
}

impl SnapResult {
    pub fn free(at: [f64; 2]) -> Self {
        Self {
            at,
            kind: None,
            guide: None,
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
    pub centre: Option<[f64; 2]>,
    pub radius: Option<f64>,
    pub vertex: Option<[f64; 2]>,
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
            Some(geometry)
        }
        Measurement::PointLine { point, line } => {
            let p = placement.model_to_sheet(*point);
            let base = placement.model_to_sheet(line.point);
            let dir = unit(line.dir).unwrap_or([1.0, 0.0]);
            let normal = [-dir[1], dir[0]];
            let along = (p[0] - base[0]) * dir[0] + (p[1] - base[1]) * dir[1];
            let foot = [base[0] + dir[0] * along, base[1] + dir[1] * along];
            Some(linear_geometry(id, vec![p, foot], dir, normal, text))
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
            Some(SnapGeometry {
                id: id.to_string(),
                kind: SnapGeometryKind::Circle,
                anchors: Vec::new(),
                along: [0.0, 0.0],
                normal: [0.0, 0.0],
                extensions: Vec::new(),
                centre: Some(c),
                radius: Some(r),
                vertex: None,
                offset: distance(text, c) - r,
                text,
            })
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
                // Infinite lines such as axis anchors have no visible-extent
                // end to measure a grid snap from.
                return None;
            }
            Some(linear_geometry(id, anchors, across, dir, text))
        }
        Measurement::Circle { centre, radius, .. } => {
            let c = placement.model_to_sheet(*centre);
            let r = radius * placement.scale;
            Some(SnapGeometry {
                id: id.to_string(),
                kind: SnapGeometryKind::Circle,
                anchors: Vec::new(),
                along: [0.0, 0.0],
                normal: [0.0, 0.0],
                extensions: Vec::new(),
                centre: Some(c),
                radius: Some(r),
                vertex: None,
                offset: distance(text, c) - r,
                text,
            })
        }
        Measurement::Angle { vertex, .. } => {
            let v = placement.model_to_sheet(*vertex);
            Some(SnapGeometry {
                id: id.to_string(),
                kind: SnapGeometryKind::Angle,
                anchors: Vec::new(),
                along: [0.0, 0.0],
                normal: [0.0, 0.0],
                extensions: Vec::new(),
                centre: None,
                radius: None,
                vertex: Some(v),
                offset: distance(text, v),
                text,
            })
        }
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
        id: id.to_string(),
        kind: SnapGeometryKind::Linear,
        anchors,
        along,
        normal,
        extensions: Vec::new(),
        centre: None,
        radius: None,
        vertex: None,
        offset,
        text,
    }
}

/// Snap a proposed text point against its own geometry and every other drawn
/// dimension on the same sheet. Alignment beats the grid when both are in
/// reach; outside `tol_mm` the request point is returned unchanged.
pub fn snap_text(own: &SnapGeometry, others: &[SnapGeometry], req: SnapRequest) -> SnapResult {
    let free = SnapResult::free(req.at);
    let tol = if req.tol_mm.is_finite() {
        req.tol_mm.max(0.0)
    } else {
        return free;
    };
    let Some(offset) = offset_at(own, req.at) else {
        return free;
    };

    let mut best: Option<(f64, f64, &SnapGeometry)> = None;
    for other in others {
        if other.id == own.id {
            continue;
        }
        let Some(target) = alignment_target(own, &req.at, other) else {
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
        let at = point_for_offset(own, req.at, target);
        let guide = alignment_guide(own, other, req.at, target, offset);
        return SnapResult {
            at,
            kind: Some(SnapKind::Align {
                other: other.id.clone(),
            }),
            guide,
        };
    }

    let (snapped, steps) = grid_offset(offset);
    if target_valid(own, snapped) && (snapped - offset).abs() <= tol {
        let at = point_for_offset(own, req.at, snapped);
        let guide = grid_guide(own, req.at, snapped);
        return SnapResult {
            at,
            kind: Some(SnapKind::Grid { steps }),
            guide,
        };
    }
    free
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

fn grid_offset(offset: f64) -> (f64, u32) {
    let sign = if offset < 0.0 { -1.0 } else { 1.0 };
    let steps = (offset.abs() / SNAP_GRID_MM).round().max(1.0);
    let mm = steps * SNAP_GRID_MM;
    (sign * mm, mm as u32)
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
    Some([
        [
            center[0] - tangent[0] * GUIDE_TICK_HALF_MM,
            center[1] - tangent[1] * GUIDE_TICK_HALF_MM,
        ],
        [
            center[0] + tangent[0] * GUIDE_TICK_HALF_MM,
            center[1] + tangent[1] * GUIDE_TICK_HALF_MM,
        ],
    ])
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

    fn linear(id: &str, anchors: [[f64; 2]; 2], normal: [f64; 2], text: [f64; 2]) -> SnapGeometry {
        linear_geometry(id, anchors.to_vec(), [normal[1], -normal[0]], normal, text)
    }

    fn def(kind: DimKind, text_at: [f64; 2]) -> DimensionDef {
        DimensionDef {
            view: Ref::new("v1"),
            kind,
            along: (kind == DimKind::Linear).then_some([1.0, 0.0, 0.0]),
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
        assert_eq!(snapped.kind, Some(SnapKind::Grid { steps: 10 }));
        let guide = snapped.guide.expect("a grid tick");
        assert_eq!(guide.len(), 2);
        close((guide[0][1] + guide[1][1]) * 0.5, 13.0);

        let free = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, 11.2],
                tol_mm: 1.0,
            },
        );
        assert_eq!(free.kind, None);
        assert_eq!(free.at, [10.0, 11.2]);
        assert_eq!(free.guide, None);
    }

    #[test]
    fn below_the_part_the_offset_is_measured_from_y_zero_downward() {
        let own = linear("d1", [[10.0, 0.0], [10.0, 3.0]], [0.0, 1.0], [10.0, -7.4]);
        let snapped = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, -7.4],
                tol_mm: 3.0,
            },
        );
        close_point(snapped.at, [10.0, -5.0]);
        assert_eq!(snapped.kind, Some(SnapKind::Grid { steps: 5 }));
    }

    #[test]
    fn a_grid_snap_never_lands_on_zero() {
        let own = linear("d1", [[10.0, 0.0], [10.0, 0.0]], [0.0, 1.0], [10.0, 2.4]);
        let snapped = snap_text(
            &own,
            &[],
            SnapRequest {
                at: [10.0, 2.4],
                tol_mm: 3.0,
            },
        );
        close_point(snapped.at, [10.0, 5.0]);
        assert_eq!(snapped.kind, Some(SnapKind::Grid { steps: 5 }));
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
        assert_eq!(snapped.kind, Some(SnapKind::Grid { steps: 10 }));
        close(snapped.at[0] * along[0] + snapped.at[1] * along[1], 3.2);
        close(snapped.at[0] * normal[0] + snapped.at[1] * normal[1], 10.0);
    }

    #[test]
    fn a_circle_snaps_its_reach_and_keeps_its_direction() {
        let dir = [0.6, 0.8];
        let radius = 10.0;
        let at = [dir[0] * 17.3, dir[1] * 17.3];
        let own = SnapGeometry {
            id: "d1".to_string(),
            kind: SnapGeometryKind::Circle,
            anchors: Vec::new(),
            along: [0.0, 0.0],
            normal: [0.0, 0.0],
            extensions: Vec::new(),
            centre: Some([0.0, 0.0]),
            radius: Some(radius),
            vertex: None,
            offset: 7.3,
            text: at,
        };
        let five = snap_text(&own, &[], SnapRequest { at, tol_mm: 3.0 });
        assert_eq!(five.kind, Some(SnapKind::Grid { steps: 5 }));
        close_point(five.at, [dir[0] * 15.0, dir[1] * 15.0]);
        let free = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        assert_eq!(free.kind, None);

        let farther = [dir[0] * 17.6, dir[1] * 17.6];
        let ten = snap_text(
            &own,
            &[],
            SnapRequest {
                at: farther,
                tol_mm: 3.0,
            },
        );
        assert_eq!(ten.kind, Some(SnapKind::Grid { steps: 10 }));
        close_point(ten.at, [dir[0] * 20.0, dir[1] * 20.0]);
    }

    #[test]
    fn an_angle_snaps_its_radius() {
        let vertex = [5.0, 6.0];
        let at = [vertex[0] + 19.0, vertex[1]];
        let own = SnapGeometry {
            id: "d1".to_string(),
            kind: SnapGeometryKind::Angle,
            anchors: Vec::new(),
            along: [0.0, 0.0],
            normal: [0.0, 0.0],
            extensions: Vec::new(),
            centre: None,
            radius: None,
            vertex: Some(vertex),
            offset: 19.0,
            text: at,
        };
        let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 1.0 });
        assert_eq!(snapped.kind, Some(SnapKind::Grid { steps: 20 }));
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
                at: [10.0, 17.9],
                tol_mm: 1.0,
            },
        );
        assert!(matches!(not_aligned.kind, Some(SnapKind::Grid { .. })));
    }

    #[test]
    fn two_angles_on_one_vertex_share_a_radius_but_another_vertex_does_not() {
        let own = SnapGeometry {
            id: "own".to_string(),
            kind: SnapGeometryKind::Angle,
            anchors: Vec::new(),
            along: [0.0, 0.0],
            normal: [0.0, 0.0],
            extensions: Vec::new(),
            centre: None,
            radius: None,
            vertex: Some([0.0, 0.0]),
            offset: 19.5,
            text: [19.5, 0.0],
        };
        let same = SnapGeometry {
            id: "same".to_string(),
            kind: SnapGeometryKind::Angle,
            anchors: Vec::new(),
            along: [0.0, 0.0],
            normal: [0.0, 0.0],
            extensions: Vec::new(),
            centre: None,
            radius: None,
            vertex: Some([0.0, 0.0]),
            offset: 19.0,
            text: [0.0, 19.0],
        };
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

        let other_vertex = SnapGeometry {
            vertex: Some([50.0, 0.0]),
            text: [50.0 + 19.0, 0.0],
            ..same.clone()
        };
        let not_aligned = snap_text(
            &own,
            &[other_vertex],
            SnapRequest {
                at: [19.5, 0.0],
                tol_mm: 1.0,
            },
        );
        assert_eq!(not_aligned.kind, Some(SnapKind::Grid { steps: 20 }));
    }

    #[test]
    fn nothing_in_reach_returns_the_request_point() {
        let own = linear("d1", [[10.0, 0.0], [10.0, 3.0]], [0.0, 1.0], [10.0, 19.5]);
        let at = [10.4, 19.5];
        let free = snap_text(&own, &[], SnapRequest { at, tol_mm: 0.2 });
        assert_eq!(free.kind, None);
        assert_eq!(free.at, at);
        assert_eq!(free.guide, None);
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

        let point_line = geometry_from_measurement(
            "point",
            &def(DimKind::Aligned, [0.0, 30.0]),
            &Measurement::PointLine {
                point: [0.0, 7.0],
                line: Line2 {
                    point: [0.0, 0.0],
                    dir: [1.0, 0.0],
                },
            },
            &placed,
        )
        .expect("a point-line geometry");
        assert_eq!(point_line.kind, SnapGeometryKind::Linear);
        close_point(point_line.anchors[0], [10.0, 34.0]);
        close_point(point_line.anchors[1], [10.0, 20.0]);
        close_point(point_line.normal, [0.0, 1.0]);
        close(point_line.offset, 16.0);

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

        let angle = geometry_from_measurement(
            "angle",
            &def(DimKind::Angle, [12.0, 4.0]),
            &Measurement::Angle {
                vertex: [1.0, 2.0],
                r1: [1.0, 0.0],
                r2: [0.0, 1.0],
                sweep: std::f64::consts::FRAC_PI_2,
            },
            &origin,
        )
        .expect("an angle geometry");
        assert_eq!(angle.kind, SnapGeometryKind::Angle);
        close_point(angle.vertex.expect("vertex"), [2.0, 4.0]);
        close(angle.offset, 10.0);
    }

    #[test]
    fn the_first_grid_step_never_rounds_to_zero() {
        for (offset, expected) in [(0.1, 5.0), (-0.1, -5.0), (2.5, 5.0), (-2.5, -5.0)] {
            let own = linear("d1", [[0.0, 0.0], [0.0, 0.0]], [0.0, 1.0], [0.0, offset]);
            let at = [0.0, offset];
            let snapped = snap_text(&own, &[], SnapRequest { at, tol_mm: 5.0 });
            assert_eq!(snapped.kind, Some(SnapKind::Grid { steps: 5 }));
            close(snapped.at[1], expected);
        }
    }

    #[test]
    fn parallel_lines_grid_snap_from_the_outermost_edge_end() {
        let origin = placement([0.0, 0.0], 1.0, [0.0, 0.0]);
        let geometry = geometry_from_measurement(
            "parallel",
            &def(DimKind::Aligned, [-9.4, 17.5]),
            &Measurement::ParallelLines {
                first: Line2 {
                    point: [3.0, 0.0],
                    dir: [1.0, 0.0],
                },
                second: Line2 {
                    point: [33.0, 35.0],
                    dir: [1.0, 0.0],
                },
                first_span: Some([[3.0, 0.0], [13.0, 0.0]]),
                second_span: Some([[33.0, 35.0], [53.0, 35.0]]),
            },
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
        assert_eq!(snapped.kind, Some(SnapKind::Grid { steps: 10 }));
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
        let own = SnapGeometry {
            id: "d1".to_string(),
            kind: SnapGeometryKind::Circle,
            anchors: Vec::new(),
            along: [0.0, 0.0],
            normal: [0.0, 0.0],
            extensions: Vec::new(),
            centre: Some([0.0, 0.0]),
            radius: Some(3.0),
            vertex: None,
            offset: -2.0,
            text: [-1.0, 0.0],
        };
        let at = [-1.0, 0.0];
        let free = snap_text(&own, &[], SnapRequest { at, tol_mm: 4.0 });
        assert_eq!(free.kind, None);
        assert_eq!(free.at, at);
        assert_eq!(free.guide, None);

        let too_far = SnapGeometry {
            id: "d2".to_string(),
            kind: SnapGeometryKind::Circle,
            anchors: Vec::new(),
            along: [0.0, 0.0],
            normal: [0.0, 0.0],
            extensions: Vec::new(),
            centre: Some([50.0, 0.0]),
            radius: Some(10.0),
            vertex: None,
            offset: -5.0,
            text: [45.0, 0.0],
        };
        let aligned = snap_text(&own, &[too_far], SnapRequest { at, tol_mm: 4.0 });
        assert_eq!(aligned.kind, None);
    }

    #[test]
    fn two_radial_dimensions_share_a_reach() {
        let own = SnapGeometry {
            id: "own".to_string(),
            kind: SnapGeometryKind::Circle,
            anchors: Vec::new(),
            along: [0.0, 0.0],
            normal: [0.0, 0.0],
            extensions: Vec::new(),
            centre: Some([0.0, 0.0]),
            radius: Some(10.0),
            vertex: None,
            offset: 7.5,
            text: [17.5, 0.0],
        };
        let other = SnapGeometry {
            id: "other".to_string(),
            kind: SnapGeometryKind::Circle,
            anchors: Vec::new(),
            along: [0.0, 0.0],
            normal: [0.0, 0.0],
            extensions: Vec::new(),
            centre: Some([50.0, 0.0]),
            radius: Some(20.0),
            vertex: None,
            offset: 8.0,
            text: [78.0, 0.0],
        };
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
}

//! Axis distances that name a point at an arc's extreme.
//!
//! The report sketch (`bugreports/20261129_1154_extrude_2.md`) is held only to
//! second order: `point_distance_x(inner arc start, outer arc centre) = 2` is
//! `r cos(theta) - r` with the inner radius `r = 2` derived from the other
//! dimensions, a double root at `theta = 0`. Two mechanisms read this shape:
//!
//! - Case A, decided once from the input in `Problem::new`: when the arc carries
//!   its own radius (or diameter) and the dimension's value equals it, the row
//!   is the chord `2 r0 sin((a - a_target) / 2)`, whose root at the extreme is
//!   simple. `r cos(theta) = value` has exactly that one solution, so the swap
//!   is the authored equation, not an approximation.
//! - Case B, decided from the solved params before the status pass: when the
//!   value equals the SOLVED radius, the row is at an extreme and is stationary
//!   there. It is excluded from the status Jacobian so the SVD reports the
//!   first-order truth (one free rotation) and the row is flagged
//!   `REDUNDANT | AT_EXTREME`.
//!
//! Both read the same operand resolution: an arc endpoint, directly or through
//! the coincident graph, and that arc's centre, directly, through the graph, or
//! through a `concentric` to another curve.

use super::Problem;
use crate::constraints::{Constraint, ConstraintKind, PointSelector, Ref, RefRole};
use crate::tolerance::{verdict_tol, LENGTH_SLACK};
use crate::Kind;

/// One case A row: the arc whose endpoint the dimension measures, the angle slot
/// that endpoint owns, the extreme it is held to, and the seed radius the chord
/// is scaled by.
#[derive(Debug, Clone, Copy)]
pub(super) struct AxisExtreme {
    pub arc: u32,
    /// Param slot of the endpoint angle (an arc's `angle_start` or `angle_end`).
    pub angle_slot: usize,
    /// The extreme's angle in radians.
    pub target_radians: f64,
    /// The seed radius, the length every chord row must be.
    pub radius0: f64,
    /// A signed row names its side, which wins over the seed. When the seed sits
    /// on the far side of the circle, the chord row's antipode is a stationary
    /// point (zero slope), so the solve cannot cross it; the seed angle is
    /// nudged onto the named side before the iteration. Unsigned rows take the
    /// seed's side and never need this.
    pub seed_angle: Option<f64>,
}

/// A structural point identity: an entity and the sub-point a reference names,
/// normalized the way `Problem::point` reads it.
type PointId = (u32, PointSelector);

fn same_length(a: f64, b: f64) -> bool {
    let scale = a.abs().max(b.abs());
    scale > 0.0 && (a - b).abs() <= LENGTH_SLACK * scale
}

/// An angle difference wrapped to `(-pi, pi]`.
fn wrap_radians(angle: f64) -> f64 {
    use std::f64::consts::TAU;
    let wrapped = (angle + std::f64::consts::PI).rem_euclid(TAU) - std::f64::consts::PI;
    if wrapped <= -std::f64::consts::PI {
        wrapped + TAU
    } else {
        wrapped
    }
}

impl Problem<'_> {
    /// The structural point a reference names. A whole line or arc reads as its
    /// start, a circle as its centre (the same fallbacks `Problem::point` takes),
    /// so two references that resolve to the same coordinate share an identity.
    fn identity_point(&self, r: &Ref) -> Option<PointId> {
        let Ref::Entity { index, point } = *r else {
            return None;
        };
        Some(self.normalise_point(index, point))
    }

    fn normalise_point(&self, index: u32, point: PointSelector) -> PointId {
        match self.kind_of(index) {
            Kind::Circle => (index, PointSelector::Center),
            Kind::Arc => match point {
                PointSelector::Center => (index, PointSelector::Center),
                PointSelector::End => (index, PointSelector::End),
                _ => (index, PointSelector::Start),
            },
            Kind::Line => match point {
                PointSelector::End => (index, PointSelector::End),
                _ => (index, PointSelector::Start),
            },
            _ => (index, point),
        }
    }

    /// Coincident point identities: only a `coincident` between two POINTS ties
    /// two identities together. A point-on-curve coincident places a point on a
    /// carrier and says nothing about the carrier's endpoints.
    fn coincident_edges(&self) -> Vec<(PointId, PointId)> {
        let mut edges = Vec::new();
        for c in &self.constraints {
            if c.kind() != Some(ConstraintKind::Coincident) {
                continue;
            }
            let (Some(a), Some(b)) = (c.ref_for(RefRole::A), c.ref_for(RefRole::B)) else {
                continue;
            };
            if !self.ref_is_point(&a) || !self.ref_is_point(&b) {
                continue;
            }
            let (Some(a), Some(b)) = (self.identity_point(&a), self.identity_point(&b)) else {
                continue;
            };
            if a != b {
                edges.push((a, b));
            }
        }
        edges
    }

    /// Concentric curve pairs: their centres are the same point, so a dimension
    /// to either centre measures the other.
    fn concentric_edges(&self) -> Vec<(u32, u32)> {
        let mut edges = Vec::new();
        for c in &self.constraints {
            if c.kind() != Some(ConstraintKind::Concentric) {
                continue;
            }
            let (Some(Ref::Entity { index: a, .. }), Some(Ref::Entity { index: b, .. })) =
                (c.ref_for(RefRole::A), c.ref_for(RefRole::B))
            else {
                continue;
            };
            if matches!(self.kind_of(a), Kind::Circle | Kind::Arc | Kind::Ellipse)
                && matches!(self.kind_of(b), Kind::Circle | Kind::Arc | Kind::Ellipse)
            {
                edges.push((a, b));
            }
        }
        edges
    }

    /// Every point reachable from `start` through coincident identities,
    /// including the start itself.
    fn reachable_points(&self, start: PointId, edges: &[(PointId, PointId)]) -> Vec<PointId> {
        let mut seen = vec![start];
        let mut at = 0;
        while at < seen.len() {
            let current = seen[at];
            at += 1;
            for &(a, b) in edges {
                let next = if a == current {
                    b
                } else if b == current {
                    a
                } else {
                    continue;
                };
                if !seen.contains(&next) {
                    seen.push(next);
                }
            }
        }
        seen
    }

    /// The arc endpoints a reference names, directly or through the coincident
    /// graph.
    ///
    /// Accepted limitations, both deliberate. A point tied to the arc by a
    /// point-on-curve coincident is not resolved: that coincident says the point
    /// lies somewhere on the carrier, not which angle it has, so such a
    /// dimension is neither swapped by case A nor reported by case B. A radius
    /// tied in by an `equal` from another curve is not the arc's own
    /// constraint: case A keeps the original `r cos(theta) - value` row, but
    /// case B still detects it on the solved radius. Only the arc's own
    /// `radius`/`diameter` can swap the row in case A.
    fn arc_endpoint_candidates(
        &self,
        r: &Ref,
        edges: &[(PointId, PointId)],
    ) -> Vec<(u32, PointSelector)> {
        let Some(start) = self.identity_point(r) else {
            return Vec::new();
        };
        self.reachable_points(start, edges)
            .into_iter()
            .filter(|&(index, point)| {
                self.kind_of(index) == Kind::Arc
                    && matches!(point, PointSelector::Start | PointSelector::End)
            })
            .collect()
    }

    /// True when `r` names the centre of `arc`, directly, through the coincident
    /// graph, or through a `concentric` chain to another curve's centre.
    fn names_centre(
        &self,
        r: &Ref,
        arc: u32,
        edges: &[(PointId, PointId)],
        concentric: &[(u32, u32)],
    ) -> bool {
        let Some(start) = self.identity_point(r) else {
            return false;
        };
        let reachable = self.reachable_points(start, edges);
        let centred_on = |index: u32| reachable.contains(&(index, PointSelector::Center));
        if centred_on(arc) {
            return true;
        }
        // The concentric closure of `arc`: every curve that shares its centre.
        let mut seen = vec![arc];
        let mut at = 0;
        while at < seen.len() {
            let current = seen[at];
            at += 1;
            for &(a, b) in concentric {
                let next = if a == current {
                    b
                } else if b == current {
                    a
                } else {
                    continue;
                };
                if !seen.contains(&next) {
                    seen.push(next);
                }
            }
        }
        seen.into_iter().any(centred_on)
    }

    /// The arc's own `radius` (or `diameter / 2`) constraint, when its value
    /// matches `value` within the length slack.
    fn own_radius_matching(&self, arc: u32, value: f64) -> Option<f64> {
        for c in &self.constraints {
            let Some(Ref::Entity { index, .. }) = c.ref_for(RefRole::Target) else {
                continue;
            };
            if index != arc {
                continue;
            }
            let radius = match c.kind() {
                Some(ConstraintKind::Radius) => c.value?,
                Some(ConstraintKind::Diameter) => c.value? / 2.0,
                _ => continue,
            };
            if same_length(value.abs(), radius.abs()) {
                return Some(radius);
            }
        }
        None
    }

    /// Case A: the static row swaps, keyed by wire index. Decided once from the
    /// input, before any iteration, so the solve has a simple root to land on.
    pub(super) fn build_axis_extremes(&self) -> std::collections::HashMap<usize, AxisExtreme> {
        let edges = self.coincident_edges();
        let concentric = self.concentric_edges();
        let mut found = std::collections::HashMap::new();
        for (ci, c) in self.constraints.iter().enumerate() {
            let wire = self.constraint_wire_indices[ci];
            if let Some(extreme) = self.axis_extreme_of(c, &edges, &concentric) {
                found.insert(wire, extreme);
            }
        }
        found
    }

    fn axis_extreme_of(
        &self,
        c: &Constraint,
        edges: &[(PointId, PointId)],
        concentric: &[(u32, u32)],
    ) -> Option<AxisExtreme> {
        let axis = match c.kind()? {
            ConstraintKind::PointDistanceX => 0,
            ConstraintKind::PointDistanceY => 1,
            _ => return None,
        };
        let value = c.value?;
        let (a, b) = (c.ref_for(RefRole::A)?, c.ref_for(RefRole::B)?);
        for (endpoint, other, endpoint_is_b) in [(a, b, false), (b, a, true)] {
            for (arc, selector) in self.arc_endpoint_candidates(&endpoint, edges) {
                if !self.names_centre(&other, arc, edges, concentric) {
                    continue;
                }
                if self.own_radius_matching(arc, value).is_none() {
                    continue;
                }
                let offset = self.offset_of(arc);
                let (angle_slot, angle0) = if selector == PointSelector::End {
                    (offset + 4, self.x0[offset + 4])
                } else {
                    (offset + 3, self.x0[offset + 3])
                };
                let target = self.extreme_angle(c, axis, endpoint_is_b, (arc, angle0))?;
                let radius0 = self.x0[offset + 2];
                // The chord is scaled by the seed radius. A zero or non-finite
                // one would make the row identically zero and leave the
                // dimension silently inert, so the authored row is kept
                // instead (and case B reports it if it lands at an extreme).
                if !radius0.is_finite() || radius0.abs() <= LENGTH_SLACK {
                    continue;
                }
                let seed_angle = (c.sign.is_some()
                    && wrap_radians(angle0.to_radians() - target).abs()
                        > std::f64::consts::FRAC_PI_2)
                    .then_some(target);
                return Some(AxisExtreme {
                    arc,
                    angle_slot,
                    target_radians: target,
                    radius0,
                    seed_angle,
                });
            }
        }
        None
    }

    /// The extreme angle the row is held to. A signed row names the side with
    /// its sign, which wins over the seed; an unsigned row takes the side the
    /// seed sits on (the precedent `curve_tangent_internal` set).
    fn extreme_angle(
        &self,
        c: &Constraint,
        axis: usize,
        endpoint_is_b: bool,
        endpoint: (u32, f64),
    ) -> Option<f64> {
        let positive = match c.sign {
            Some(sign) => {
                // `d = b - a`, so an endpoint in the B slot moves with +value
                // and one in the A slot with -value.
                let coefficient = if endpoint_is_b { 1.0 } else { -1.0 };
                sign * coefficient > 0.0
            }
            None => {
                let offset = self.offset_of(endpoint.0);
                let a = endpoint.1.to_radians();
                let u0 = self.x0[offset + 2] * a.cos();
                let u = if axis == 0 {
                    u0
                } else {
                    self.x0[offset + 2] * a.sin()
                };
                u >= 0.0
            }
        };
        Some(match (axis, positive) {
            (0, true) => 0.0,
            (0, false) => std::f64::consts::PI,
            (1, true) => std::f64::consts::FRAC_PI_2,
            _ => -std::f64::consts::FRAC_PI_2,
        })
    }

    /// Case B: the wire indices whose solved geometry makes an axis distance a
    /// stationary row at an arc's extreme. A row already swapped by case A is
    /// a first-order driver now and never reported here.
    pub fn at_extreme_rows(&self, x: &[f64]) -> Vec<usize> {
        let edges = self.coincident_edges();
        let concentric = self.concentric_edges();
        let tol = verdict_tol(self.scale);
        let mut rows = Vec::new();
        for (ci, c) in self.constraints.iter().enumerate() {
            let wire = self.constraint_wire_indices[ci];
            if self.axis_extreme.contains_key(&wire) {
                continue;
            }
            if !matches!(
                c.kind(),
                Some(ConstraintKind::PointDistanceX | ConstraintKind::PointDistanceY)
            ) {
                continue;
            }
            let Some(value) = c.value else { continue };
            let (Some(a), Some(b)) = (c.ref_for(RefRole::A), c.ref_for(RefRole::B)) else {
                continue;
            };
            let mut hit = false;
            for endpoint in [a, b] {
                for (arc, _) in self.arc_endpoint_candidates(&endpoint, &edges) {
                    let other = if endpoint == a { b } else { a };
                    if !self.names_centre(&other, arc, &edges, &concentric) {
                        continue;
                    }
                    let radius = self.params(x, arc)[2];
                    if radius > 0.0 && (value.abs() - radius).abs() <= tol {
                        hit = true;
                        break;
                    }
                }
                if hit {
                    break;
                }
            }
            if hit {
                rows.push(wire);
            }
        }
        rows
    }

    /// The case A row's chord form, when this constraint has one.
    pub(super) fn axis_extreme(&self, wire: usize) -> Option<&AxisExtreme> {
        self.axis_extreme.get(&wire)
    }

    /// The seed-angle adjustments a signed case A row needs: `(param index,
    /// degrees)` for each seed that sits on the far side of the circle from the
    /// side its sign names. Sorted so the caller applies a deterministic order.
    pub fn seed_adjustments(&self) -> Vec<(usize, f64)> {
        let mut out: Vec<(usize, f64)> = self
            .axis_extreme
            .values()
            .filter_map(|extreme| {
                extreme
                    .seed_angle
                    .map(|angle| (extreme.angle_slot, angle.to_degrees()))
            })
            .collect();
        out.sort_by_key(|&(index, _)| index);
        out
    }
}

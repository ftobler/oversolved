//! Two curve ends that lie on each other's curve where the curves are tangent.
//!
//! The three constraints leave one point for both ends, but only to second
//! order: each end can slide along its curve by the square root of radius times
//! error before a row sees it, so a solve that meets every row to 1e-7 leaves
//! the ends thousandths apart. The two point-on-curve rows are solved as what
//! they say together, "these ends coincide".
//!
//! Decided once from the reference shape, like the extreme rows (`extreme.rs`).
//! Each constraint keeps exactly one row of its own, so what is reported per
//! constraint stays on the constraints the user sees.

use super::geom::bezier_deriv2;
use super::jacobian::RowBuf;
use super::{Problem, P2};
use crate::constraints::{Constraint, ConstraintKind, PointSelector, Ref, RefRole};
use crate::tolerance::{tangent_slide, verdict_tol, MAX_SLIDE_SHARE};
use crate::Kind;
use solver_core::sparse::SparseRow;
use std::collections::{HashMap, HashSet};

/// The row one of the two constraints takes: the offset of `ends[0]` from
/// `ends[1]` along `dir`.
#[derive(Debug, Clone, Copy)]
pub(super) struct EndTie {
    pub ends: [Ref; 2],
    /// Across the curves for the first constraint, which is what its own row
    /// measures there, and along them for the second. Constant, so the rows are
    /// as simple as those of a coincident between two points.
    dir: P2,
}

/// What a curve does at one of its ends.
struct EndShape {
    at: P2,
    /// Unit direction, whichever way along.
    along: P2,
    /// Points to the centre of curvature, `1 / radius` long.
    bend: P2,
    length: f64,
}

/// A point-on-curve constraint read as "this end lies on that curve".
struct EndOn {
    wire: usize,
    end: Ref,
    owner: u32,
    host: u32,
}

impl Problem<'_> {
    pub(super) fn build_end_ties(&self) -> HashMap<usize, EndTie> {
        let tangents: HashSet<(u32, u32)> = self
            .constraints
            .iter()
            .filter(|c| c.kind() == Some(ConstraintKind::Tangent))
            .filter_map(|c| self.tangent_operands(c))
            .flat_map(|(a, b, _)| [(a, b), (b, a)])
            .collect();
        let mut ties = HashMap::new();
        if tangents.is_empty() {
            return ties;
        }
        let ons: Vec<EndOn> = (0..self.constraints.len())
            .filter_map(|ci| self.end_on(ci))
            .filter(|on| tangents.contains(&(on.owner, on.host)))
            .collect();
        for (i, first) in ons.iter().enumerate() {
            for second in &ons[i + 1..] {
                let mutual = first.owner == second.host && first.host == second.owner;
                let taken = [first, second].iter().any(|on| ties.contains_key(&on.wire));
                if !mutual || taken {
                    continue;
                }
                let slid = self.slid_direction(&self.reference, first.end, second.end);
                let Some(along) = slid else {
                    continue;
                };
                let ends = [first.end, second.end];
                let across = [-along[1], along[0]];
                ties.insert(first.wire, EndTie { ends, dir: across });
                ties.insert(second.wire, EndTie { ends, dir: along });
            }
        }
        ties
    }

    fn end_on(&self, ci: usize) -> Option<EndOn> {
        let c: &Constraint = self.constraints[ci];
        if c.kind() != Some(ConstraintKind::Coincident) {
            return None;
        }
        let (a, b) = (c.ref_for(RefRole::A)?, c.ref_for(RefRole::B)?);
        let (end, on) = if self.ref_is_point(&a) {
            (a, b)
        } else {
            (b, a)
        };
        let (Ref::Entity { index: owner, .. }, Ref::Entity { index: host, .. }) = (end, on) else {
            return None;
        };
        (!self.ref_is_point(&on) && owner != host).then_some(EndOn {
            wire: self.constraint_wire_indices[ci],
            end,
            owner,
            host,
        })
    }

    /// The common direction of two curves at ends that slid apart, or `None`
    /// when the ends have to stay two points.
    fn slid_direction(&self, x: &[f64], p: Ref, q: Ref) -> Option<P2> {
        let (a, b) = (self.end_shape(x, p)?, self.end_shape(x, q)?);
        let shorter = a.length.min(b.length);
        let gap = (a.at[0] - b.at[0]).hypot(a.at[1] - b.at[1]);
        // Curves that bend alike touch all along: two lines, two arcs of one
        // circle. Their ends are free to overlap.
        let slide = self.slide_between(&a, &b);
        (gap <= MAX_SLIDE_SHARE * shorter && slide <= shorter).then_some(b.along)
    }

    /// How far along each other two ends may miss while both rows are met.
    fn slide_between(&self, a: &EndShape, b: &EndShape) -> f64 {
        // The two ends are not at one place yet, so only the side each bends to is
        // compared, not the exact direction.
        let (bend_a, bend_b) = (a.bend[0].hypot(a.bend[1]), b.bend[0].hypot(b.bend[1]));
        let same_side = a.bend[0] * b.bend[0] + a.bend[1] * b.bend[1] > 0.0;
        let parting = (bend_a - if same_side { bend_b } else { -bend_b }).abs();
        tangent_slide(verdict_tol(self.scale), parting)
    }

    pub(super) fn tie_holds(&self, tie: &EndTie, x: &[f64]) -> bool {
        self.slid_direction(x, tie.ends[0], tie.ends[1]).is_some()
    }

    /// The most the ties can add to the residual of a sketch whose stated rows
    /// can all be met.
    pub fn end_tie_reach(&self, x: &[f64]) -> f64 {
        let reach = |tie: &EndTie| {
            let shapes = (
                self.end_shape(x, tie.ends[0]),
                self.end_shape(x, tie.ends[1]),
            );
            match shapes {
                (Some(a), Some(b)) => self.slide_between(&a, &b),
                _ => f64::INFINITY,
            }
        };
        self.end_ties.values().map(reach).sum()
    }

    fn end_shape(&self, x: &[f64], end: Ref) -> Option<EndShape> {
        let Ref::Entity { index, point } = end else {
            return None;
        };
        let at_end = match point {
            PointSelector::Start => false,
            PointSelector::End => true,
            _ => return None,
        };
        let at = self.point(x, end);
        let ep = self.params(x, index);
        match self.kind_of(index) {
            Kind::Line => {
                let d = [ep[2] - ep[0], ep[3] - ep[1]];
                let length = d[0].hypot(d[1]);
                (length > 0.0).then(|| EndShape {
                    at,
                    along: [d[0] / length, d[1] / length],
                    bend: [0.0, 0.0],
                    length,
                })
            }
            Kind::Arc => {
                let (radius, a0, a1) = (ep[2], ep[3], ep[4]);
                let (sin, cos) = (if at_end { a1 } else { a0 }).to_radians().sin_cos();
                (radius > 0.0).then(|| EndShape {
                    at,
                    along: [-sin, cos],
                    bend: [-cos / radius, -sin / radius],
                    length: radius * (a1 - a0).rem_euclid(360.0).to_radians(),
                })
            }
            Kind::Spline => {
                let piece = [
                    [ep[0], ep[1]],
                    [ep[2], ep[3]],
                    [ep[4], ep[5]],
                    [ep[6], ep[7]],
                ];
                piece_end_shape(piece, at_end, polyline_length(&piece))
            }
            Kind::FitSpline => {
                let fit = self.fit_spline(x, index)?;
                let piece = fit.piece(if at_end { fit.piece_count() - 1 } else { 0 });
                let knots: Vec<P2> = fit.knots().iter().map(|&u| fit.eval(u)).collect();
                piece_end_shape(piece, at_end, polyline_length(&knots))
            }
            _ => None,
        }
    }

    pub(super) fn r_end_tie(&self, tie: &EndTie, x: &[f64], r: &mut Vec<f64>) {
        let (p, q) = (self.point(x, tie.ends[0]), self.point(x, tie.ends[1]));
        r.push((p[0] - q[0]) * tie.dir[0] + (p[1] - q[1]) * tie.dir[1]);
    }

    pub(super) fn jac_end_tie(&self, tie: &EndTie, x: &[f64], rows: &mut Vec<SparseRow>) {
        let mut row = RowBuf::new();
        for (end, sign) in [(tie.ends[0], 1.0), (tie.ends[1], -1.0)] {
            for (col, dpx, dpy) in self.point_jac(x, end) {
                row.add(col, sign * (dpx * tie.dir[0] + dpy * tie.dir[1]));
            }
        }
        rows.push(row.finish());
    }

    pub fn has_end_ties(&self) -> bool {
        !self.end_ties.is_empty()
    }
}

fn polyline_length(points: &[P2]) -> f64 {
    points
        .windows(2)
        .map(|w| (w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1]))
        .sum()
}

/// The shape of a cubic at one of its ends.
fn piece_end_shape(piece: [P2; 4], at_end: bool, length: f64) -> Option<EndShape> {
    let [a, b, c, d] = piece;
    // Curvature as a vector does not depend on which way the curve is walked.
    let from = if at_end { [d, c, b, a] } else { piece };
    let first = [
        3.0 * (from[1][0] - from[0][0]),
        3.0 * (from[1][1] - from[0][1]),
    ];
    let speed = first[0].hypot(first[1]);
    if speed <= 0.0 {
        return None;
    }
    let along = [first[0] / speed, first[1] / speed];
    let flat: Vec<f64> = from.iter().flatten().copied().collect();
    let second = bezier_deriv2(&flat, 0.0);
    let bend = (along[0] * second[1] - along[1] * second[0]) / (speed * speed);
    Some(EndShape {
        at: from[0],
        along,
        bend: [-along[1] * bend, along[0] * bend],
        length,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cubic_quarter_circle_bends_towards_its_centre_at_both_ends() {
        let k = 0.552_284_75;
        let quarter = [[1.0, 0.0], [1.0, k], [k, 1.0], [0.0, 1.0]];
        for (at_end, towards_centre) in [(false, [-1.0, 0.0]), (true, [0.0, -1.0])] {
            let shape = piece_end_shape(quarter, at_end, 1.5).expect("a curve");
            for (got, want) in shape.bend.iter().zip(towards_centre) {
                // The cubic is only close to the circle.
                assert!((got - want).abs() < 0.03, "{:?}", shape.bend);
            }
        }
    }
}

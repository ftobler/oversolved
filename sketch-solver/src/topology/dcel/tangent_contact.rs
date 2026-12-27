//! Exact closest approach between a line/arc and a circle/arc. The declared
//! free tangent uses this instead of the numeric closest-point search: an
//! alternating search stalls on a line/circle tangency because each coordinate
//! is already optimal at any point of the shallow tangent valley, leaving a gap
//! that reads as unmet even though the curves touch.

use super::super::curve_intersect::Hit;
use super::super::profile_loops::Vec2;
use super::super::{TOL_TOPOLOGY_EPS as EPS, TWO_PI};
use super::{angle_in_arc, pymod, TopoEntity};

#[derive(Clone, Copy)]
enum Carrier {
    Line {
        p0: Vec2,
        p1: Vec2,
    },
    Circle {
        center: Vec2,
        radius: f64,
    },
    Arc {
        center: Vec2,
        radius: f64,
        start_deg: f64,
        end_deg: f64,
    },
}

impl Carrier {
    fn from_entity(e: &TopoEntity) -> Option<Self> {
        match *e {
            TopoEntity::Line { start, end, .. } => Some(Carrier::Line { p0: start, p1: end }),
            TopoEntity::Circle { center, radius, .. } => Some(Carrier::Circle { center, radius }),
            TopoEntity::Arc {
                center,
                radius,
                angle_start,
                angle_end,
                ..
            } => Some(Carrier::Arc {
                center,
                radius,
                start_deg: angle_start,
                end_deg: angle_end,
            }),
            _ => None,
        }
    }

    fn param(&self, t: f64) -> Option<f64> {
        match *self {
            Carrier::Line { .. } => {
                if (-EPS..=1.0 + EPS).contains(&t) {
                    Some(t.clamp(0.0, 1.0))
                } else {
                    None
                }
            }
            Carrier::Circle { .. } => Some(pymod(t, TWO_PI)),
            Carrier::Arc {
                radius,
                start_deg,
                end_deg,
                ..
            } => angle_in_arc(t, radius, start_deg, end_deg).then(|| pymod(t, TWO_PI)),
        }
    }

    fn point(&self, t: f64) -> Vec2 {
        match *self {
            Carrier::Line { p0, p1 } => [p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])],
            Carrier::Circle { center, radius } | Carrier::Arc { center, radius, .. } => {
                [center[0] + radius * t.cos(), center[1] + radius * t.sin()]
            }
        }
    }

    fn center_radius(&self) -> Option<(Vec2, f64)> {
        match *self {
            Carrier::Circle { center, radius } | Carrier::Arc { center, radius, .. } => {
                Some((center, radius))
            }
            Carrier::Line { .. } => None,
        }
    }

    fn line(&self) -> Option<(Vec2, Vec2)> {
        match *self {
            Carrier::Line { p0, p1 } => Some((p0, p1)),
            _ => None,
        }
    }

    fn arc_end_angles(&self) -> Option<(f64, f64)> {
        match *self {
            Carrier::Arc {
                start_deg, end_deg, ..
            } => Some((crate::radians(start_deg), crate::radians(end_deg))),
            _ => None,
        }
    }
}

fn line_dir(p0: Vec2, p1: Vec2) -> Option<(Vec2, f64)> {
    let d = [p1[0] - p0[0], p1[1] - p0[1]];
    let len2 = d[0] * d[0] + d[1] * d[1];
    (len2 > EPS * EPS).then_some((d, len2))
}

fn radial(center: Vec2, point: Vec2, fallback: f64) -> f64 {
    let dx = point[0] - center[0];
    let dy = point[1] - center[1];
    if dx.hypot(dy) > EPS {
        dy.atan2(dx)
    } else {
        fallback
    }
}

fn consider(best: &mut Option<(f64, Hit)>, a: &Carrier, b: &Carrier, ta: f64, tb: f64) {
    let (Some(ta), Some(tb)) = (a.param(ta), b.param(tb)) else {
        return;
    };
    let pa = a.point(ta);
    let pb = b.point(tb);
    let gap = (pa[0] - pb[0]).hypot(pa[1] - pb[1]);
    if best.as_ref().is_some_and(|(best_gap, _)| gap >= *best_gap) {
        return;
    }
    *best = Some((
        gap,
        Hit {
            point: [(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5],
            t_a: ta,
            t_b: tb,
        },
    ));
}

/// Closest pair between a finite segment and a circle or arc.
fn line_round(best: &mut Option<(f64, Hit)>, line: &Carrier, round: &Carrier, line_is_a: bool) {
    let Some((p0, p1)) = line.line() else {
        return;
    };
    let Some((center, radius)) = round.center_radius() else {
        return;
    };
    let push = |best: &mut Option<(f64, Hit)>, t: f64, angle: f64| {
        if line_is_a {
            consider(best, line, round, t, angle);
        } else {
            consider(best, round, line, angle, t);
        }
    };
    let arc_span = match *round {
        Carrier::Arc {
            start_deg, end_deg, ..
        } => Some((crate::radians(start_deg), crate::radians(end_deg))),
        Carrier::Circle { .. } => None,
        Carrier::Line { .. } => None,
    };
    let Some((d, len2)) = line_dir(p0, p1) else {
        if let Some((start, end)) = arc_span {
            push(best, 0.0, radial(center, p0, start));
            push(best, 0.0, start);
            push(best, 0.0, end);
        } else {
            push(best, 0.0, radial(center, p0, 0.0));
        }
        return;
    };
    let len = len2.sqrt();
    let along = d[1].atan2(d[0]);
    let fallback = along + std::f64::consts::FRAC_PI_2;
    let clamp_on_line = |p: Vec2| -> (f64, Vec2) {
        let t = (((p[0] - p0[0]) * d[0] + (p[1] - p0[1]) * d[1]) / len2).clamp(0.0, 1.0);
        (t, [p0[0] + t * d[0], p0[1] + t * d[1]])
    };
    let (foot_t, foot) = clamp_on_line(center);
    if (foot[0] - center[0]).hypot(foot[1] - center[1]) > EPS {
        push(best, foot_t, radial(center, foot, fallback));
    } else {
        // A line through the centre crosses the circle at two points on the
        // line itself; normal contact points would sit off the line.
        let unit = [d[0] / len, d[1] / len];
        let s_center = (center[0] - p0[0]) * unit[0] + (center[1] - p0[1]) * unit[1];
        for (delta, angle) in [(radius, along), (-radius, along + std::f64::consts::PI)] {
            let t = (s_center + delta) / len;
            if (-EPS..=1.0 + EPS).contains(&t) {
                push(best, t, angle);
            }
        }
    }
    for (t, p) in [(0.0, p0), (1.0, p1)] {
        if (p[0] - center[0]).hypot(p[1] - center[1]) > EPS {
            push(best, t, radial(center, p, fallback));
        } else if let Some((start, end)) = arc_span {
            push(best, t, start);
            push(best, t, end);
        } else {
            push(best, t, fallback);
        }
    }
    if let Some((start, end)) = arc_span {
        for angle in [start, end] {
            let e = round.point(angle);
            let (t, _) = clamp_on_line(e);
            push(best, t, angle);
        }
    }
}

/// Closest pair between two circular carriers (full circles or arcs).
fn round_round(best: &mut Option<(f64, Hit)>, a: &Carrier, b: &Carrier) {
    let (Some((ca, _)), Some((cb, _))) = (a.center_radius(), b.center_radius()) else {
        return;
    };
    let dx = cb[0] - ca[0];
    let dy = cb[1] - ca[1];
    let d = dx.hypot(dy);
    let pi = std::f64::consts::PI;
    if d > EPS {
        let theta = dy.atan2(dx);
        for ta in [theta, theta + pi] {
            for tb in [theta, theta + pi] {
                consider(best, a, b, ta, tb);
            }
        }
    } else {
        let mut directions = vec![0.0];
        if let Some((start, end)) = a.arc_end_angles() {
            directions.extend([start, end]);
        }
        if let Some((start, end)) = b.arc_end_angles() {
            directions.extend([start, end]);
        }
        for angle in directions {
            consider(best, a, b, angle, angle);
        }
    }
    if let Some((start, end)) = a.arc_end_angles() {
        for angle in [start, end] {
            if d > EPS {
                let p = a.point(angle);
                consider(best, a, b, angle, radial(cb, p, angle + pi));
            }
        }
    }
    if let Some((start, end)) = b.arc_end_angles() {
        for angle in [start, end] {
            if d > EPS {
                let p = b.point(angle);
                consider(best, a, b, radial(ca, p, angle), angle);
            }
        }
    }
    if let (Some((a0, a1)), Some((b0, b1))) = (a.arc_end_angles(), b.arc_end_angles()) {
        for ta in [a0, a1] {
            for tb in [b0, b1] {
                consider(best, a, b, ta, tb);
            }
        }
    }
}

/// The exact closest approach of an analytic line/arc/circle pair, or `None`
/// when either entity is a curve kind the closed forms do not cover.
pub(super) fn exact_closest(a: &TopoEntity, b: &TopoEntity) -> Option<(Hit, f64)> {
    let ca = Carrier::from_entity(a)?;
    let cb = Carrier::from_entity(b)?;
    let mut best: Option<(f64, Hit)> = None;
    match (ca, cb) {
        (Carrier::Line { .. }, Carrier::Line { .. }) => return None,
        (Carrier::Line { .. }, Carrier::Circle { .. }) => {
            line_round(&mut best, &ca, &cb, true);
        }
        (Carrier::Circle { .. }, Carrier::Line { .. }) => {
            line_round(&mut best, &cb, &ca, false);
        }
        (Carrier::Line { .. }, Carrier::Arc { .. }) => {
            line_round(&mut best, &ca, &cb, true);
        }
        (Carrier::Arc { .. }, Carrier::Line { .. }) => {
            line_round(&mut best, &cb, &ca, false);
        }
        (Carrier::Circle { .. }, Carrier::Circle { .. })
        | (Carrier::Circle { .. }, Carrier::Arc { .. })
        | (Carrier::Arc { .. }, Carrier::Circle { .. })
        | (Carrier::Arc { .. }, Carrier::Arc { .. }) => {
            round_round(&mut best, &ca, &cb);
        }
    }
    best.map(|(gap, hit)| (hit, gap))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::radians;

    fn line(start: Vec2, end: Vec2) -> TopoEntity {
        TopoEntity::Line {
            construction: false,
            start,
            end,
        }
    }

    fn circle(center: Vec2, radius: f64) -> TopoEntity {
        TopoEntity::Circle {
            construction: false,
            center,
            radius,
        }
    }

    fn arc(center: Vec2, radius: f64, a0: f64, a1: f64) -> TopoEntity {
        let at = |deg: f64| {
            let a = radians(deg);
            [center[0] + radius * a.cos(), center[1] + radius * a.sin()]
        };
        TopoEntity::Arc {
            construction: false,
            center,
            radius,
            angle_start: a0,
            angle_end: a1,
            start: at(a0),
            end: at(a1),
        }
    }

    #[test]
    fn line_and_circle_contact_at_the_perpendicular_foot() {
        let c = circle([0.0, 0.0], 2.0);
        let l = line([-5.0, 2.0], [5.0, 2.0]);
        let (hit, gap) = exact_closest(&l, &c).expect("analytic pair");
        assert!(gap < 1e-12);
        assert!((hit.point[1] - 2.0).abs() < 1e-9);
        assert!((hit.point[0]).abs() < 1e-9);
        assert!((hit.t_a - 0.5).abs() < 1e-9);
    }

    #[test]
    fn arc_span_clips_the_contact_to_the_authored_sweep() {
        let a = arc([0.0, 0.0], 2.0, 180.0, 360.0);
        let c = circle([0.0, -4.0], 2.0);
        let (hit, gap) = exact_closest(&a, &c).expect("analytic pair");
        assert!(gap < 1e-12);
        assert!((hit.point[1] + 2.0).abs() < 1e-9);
        assert!((hit.point[0]).abs() < 1e-9);
        assert!((hit.t_a.to_degrees() - 270.0).abs() < 1e-9);
    }

    #[test]
    fn two_external_tangent_circles_meet_on_the_centre_line() {
        let a = circle([0.0, 0.0], 3.0);
        let b = circle([7.0, 0.0], 4.0);
        let (hit, gap) = exact_closest(&a, &b).expect("analytic pair");
        assert!(gap < 1e-12);
        assert!((hit.point[0] - 3.0).abs() < 1e-9);
    }

    #[test]
    fn an_arc_that_touches_a_circle_at_its_endpoint_keeps_the_endpoint() {
        let a = arc([0.0, 0.0], 2.0, 0.0, 90.0);
        let c = circle([0.0, 4.0], 2.0);
        let (hit, gap) = exact_closest(&a, &c).expect("analytic pair");
        assert!(gap < 1e-12);
        assert!((hit.t_a.to_degrees() - 90.0).abs() < 1e-9);
    }

    #[test]
    fn a_line_through_the_centre_contacts_at_a_crossing_on_both_curves() {
        let c = circle([0.0, 0.0], 2.0);
        let l = line([-3.0, 0.0], [3.0, 0.0]);
        let (hit, gap) = exact_closest(&l, &c).expect("analytic pair");
        assert!(gap < 1e-12);
        let x = hit.point[0];
        assert!((x.abs() - 2.0).abs() < 1e-9);
        assert!(hit.point[1].abs() < 1e-9);
    }

    #[test]
    fn a_zero_length_line_reaches_the_arc_interior_radial_point() {
        let a = arc([0.0, 0.0], 2.0, -30.0, 30.0);
        let l = line([3.0, 0.0], [3.0, 0.0]);
        let (hit, gap) = exact_closest(&l, &a).expect("analytic pair");
        assert!((gap - 1.0).abs() < 1e-9);
        assert!(hit.t_b.to_degrees().abs() < 1e-9);
        assert!((hit.point[0] - 2.5).abs() < 1e-9);
    }
}

//! Exact area and enclosure of a loop of curves, for the sketch-area model.
//!
//! `profile_loops` reads a loop as a polygon at a sample count the caller picks.
//! That is right for a picture, and wrong for "does this area surround that
//! loop": one sample per arc cuts a square out of a round outline it sits in,
//! and any fixed count only moves the distance at which the answer turns wrong.
//! Here a curve is split until the point asked about is farther from the chord
//! than the curve can be, so the answer is that of the curve.

use crate::curve_split::bezier_point;
use crate::profile_loops::{
    arc_sweep, ellipse_arc_sweep, loop_centroid, point_segment_dist, EdgeGeom, ProfiledEdge,
};
use crate::{radians, Vec2};

/// Halvings after which a point counts as lying on the curve: past this the
/// chord is shorter than the rounding of the coordinates.
const MAX_HALVINGS: u32 = 48;

/// Two loops whose areas agree to this share are one outline drawn twice, and
/// neither is inside the other.
const SAME_AREA: f64 = 1e-9;

fn cross(a: Vec2, b: Vec2) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn sub(a: Vec2, b: Vec2) -> Vec2 {
    [a[0] - b[0], a[1] - b[1]]
}

fn len(a: Vec2) -> f64 {
    a[0].hypot(a[1])
}

/// One smooth piece of a loop, over a parameter from 0 to 1.
enum Piece {
    Line(Vec2, Vec2),
    /// `center + u cos(phi) + v sin(phi)` for `phi` from `from` over `sweep`:
    /// a circular or an elliptical arc.
    Sweep {
        center: Vec2,
        u: Vec2,
        v: Vec2,
        from: f64,
        sweep: f64,
    },
    Cubic([Vec2; 4]),
}

impl Piece {
    fn at(&self, t: f64) -> Vec2 {
        match self {
            Piece::Line(a, b) => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])],
            Piece::Sweep {
                center,
                u,
                v,
                from,
                sweep,
            } => {
                let (s, c) = (from + t * sweep).sin_cos();
                [
                    center[0] + c * u[0] + s * v[0],
                    center[1] + c * u[1] + s * v[1],
                ]
            }
            Piece::Cubic([p0, p1, p2, p3]) => bezier_point(*p0, *p1, *p2, *p3, t),
        }
    }

    fn velocity(&self, t: f64) -> Vec2 {
        match self {
            Piece::Line(a, b) => sub(*b, *a),
            Piece::Sweep {
                u, v, from, sweep, ..
            } => {
                let (s, c) = (from + t * sweep).sin_cos();
                [sweep * (c * v[0] - s * u[0]), sweep * (c * v[1] - s * u[1])]
            }
            Piece::Cubic([p0, p1, p2, p3]) => {
                let s = 1.0 - t;
                let (d0, d1, d2) = (sub(*p1, *p0), sub(*p2, *p1), sub(*p3, *p2));
                let axis = |k: usize| 3.0 * (s * s * d0[k] + 2.0 * s * t * d1[k] + t * t * d2[k]);
                [axis(0), axis(1)]
            }
        }
    }

    /// The largest second derivative. A chord over a parameter span `h` stays
    /// within `h * h / 8` of this from the curve.
    fn bend(&self) -> f64 {
        match self {
            Piece::Line(..) => 0.0,
            Piece::Sweep { u, v, sweep, .. } => sweep * sweep * len(*u).max(len(*v)),
            Piece::Cubic([p0, p1, p2, p3]) => {
                let second = |a: &Vec2, b: &Vec2, c: &Vec2| {
                    len([a[0] - 2.0 * b[0] + c[0], a[1] - 2.0 * b[1] + c[1]])
                };
                6.0 * second(p0, p1, p2).max(second(p1, p2, p3))
            }
        }
    }

    /// Twice the area swept from `origin` along the piece, signed.
    fn swept(&self, origin: Vec2) -> f64 {
        match self {
            Piece::Line(a, b) => cross(sub(*a, origin), sub(*b, origin)),
            Piece::Sweep {
                center,
                u,
                v,
                sweep,
                ..
            } => {
                cross(sub(*center, origin), sub(self.at(1.0), self.at(0.0))) + cross(*u, *v) * sweep
            }
            Piece::Cubic(_) => {
                // The integrand is a quintic, which three Gauss points integrate
                // exactly.
                let g = 0.5 * 0.6_f64.sqrt();
                [(0.5 - g, 5.0), (0.5, 8.0), (0.5 + g, 5.0)]
                    .into_iter()
                    .map(|(t, w)| w * cross(sub(self.at(t), origin), self.velocity(t)))
                    .sum::<f64>()
                    / 18.0
            }
        }
    }

    /// Corners of a box that holds the piece, not necessarily the smallest.
    fn hull(&self) -> Vec<Vec2> {
        match self {
            Piece::Line(a, b) => vec![*a, *b],
            Piece::Sweep { center, u, v, .. } => {
                let (rx, ry) = (u[0].hypot(v[0]), u[1].hypot(v[1]));
                vec![
                    [center[0] - rx, center[1] - ry],
                    [center[0] + rx, center[1] + ry],
                ]
            }
            Piece::Cubic(poles) => poles.to_vec(),
        }
    }
}

/// The pieces of one edge, in travel order.
fn pieces(geom: &EdgeGeom) -> Vec<Piece> {
    let axes = |a: f64, b: f64, theta: f64| {
        let (s, c) = radians(theta).sin_cos();
        ([a * c, a * s], [-b * s, b * c])
    };
    match geom {
        EdgeGeom::Line { start, end } => vec![Piece::Line(*start, *end)],
        EdgeGeom::Arc {
            center,
            radius,
            angle_start_deg,
            angle_end_deg,
            ccw,
            ..
        } => {
            let (from, sweep) = arc_sweep(*angle_start_deg, *angle_end_deg, *ccw);
            vec![Piece::Sweep {
                center: *center,
                u: [*radius, 0.0],
                v: [0.0, *radius],
                from,
                sweep,
            }]
        }
        EdgeGeom::EllipseArc {
            center,
            a,
            b,
            theta,
            angle_start_deg,
            angle_end_deg,
            ccw,
            ..
        } => {
            let (u, v) = axes(*a, *b, *theta);
            let (from, sweep) = ellipse_arc_sweep(*angle_start_deg, *angle_end_deg, *ccw);
            vec![Piece::Sweep {
                center: *center,
                u,
                v,
                from,
                sweep,
            }]
        }
        EdgeGeom::Ellipse {
            center,
            a,
            b,
            theta,
        } => {
            let (u, v) = axes(*a, *b, *theta);
            vec![Piece::Sweep {
                center: *center,
                u,
                v,
                from: 0.0,
                sweep: 2.0 * std::f64::consts::PI,
            }]
        }
        EdgeGeom::Spline { start, c1, c2, end } => vec![Piece::Cubic([*start, *c1, *c2, *end])],
        EdgeGeom::FitSpline { poles, .. } => (0..poles.len().saturating_sub(1) / 3)
            .map(|i| {
                Piece::Cubic([
                    poles[3 * i],
                    poles[3 * i + 1],
                    poles[3 * i + 2],
                    poles[3 * i + 3],
                ])
            })
            .collect(),
    }
}

/// The region one loop bounds.
struct Region {
    pieces: Vec<Piece>,
    lo: Vec2,
    hi: Vec2,
}

impl Region {
    fn of<'e>(edges: impl IntoIterator<Item = &'e EdgeGeom>) -> Region {
        let pieces: Vec<Piece> = edges.into_iter().flat_map(pieces).collect();
        let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
        for p in pieces.iter().flat_map(Piece::hull) {
            for k in 0..2 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        Region { pieces, lo, hi }
    }

    /// The straight steps that close the loop where one piece ends a merge width
    /// from the start of the next.
    fn gaps(&self) -> impl Iterator<Item = (Vec2, Vec2)> + '_ {
        let n = self.pieces.len();
        (0..n).map(move |i| (self.pieces[i].at(1.0), self.pieces[(i + 1) % n].at(0.0)))
    }

    fn signed_area(&self) -> f64 {
        let Some(first) = self.pieces.first() else {
            return 0.0;
        };
        // Measured from the loop itself: far from the origin the products are
        // large and their difference loses the small areas.
        let origin = first.at(0.0);
        let curves: f64 = self.pieces.iter().map(|p| p.swept(origin)).sum();
        let gaps: f64 = self
            .gaps()
            .map(|(a, b)| cross(sub(a, origin), sub(b, origin)))
            .sum();
        0.5 * (curves + gaps)
    }

    fn holds(&self, p: Vec2) -> bool {
        if !(p[0] >= self.lo[0] && p[0] <= self.hi[0] && p[1] >= self.lo[1] && p[1] <= self.hi[1]) {
            return false;
        }
        let mut inside = false;
        for piece in &self.pieces {
            inside ^= crosses(
                piece,
                piece.bend(),
                p,
                (0.0, piece.at(0.0)),
                (1.0, piece.at(1.0)),
                0,
            );
        }
        for (a, b) in self.gaps() {
            inside ^= chord_crosses(p, a, b);
        }
        inside
    }

    /// A point verified inside the loop: the centroid when it is, otherwise a
    /// step off a piece to either side. `None` for a loop too thin to step into.
    fn probe(&self, centroid: Vec2) -> Option<Vec2> {
        if self.holds(centroid) {
            return Some(centroid);
        }
        for piece in &self.pieces {
            for t in [0.5, 0.23, 0.77] {
                let d = piece.velocity(t);
                let size = len(d);
                if size.is_nan() || size <= 0.0 {
                    continue;
                }
                let m = piece.at(t);
                for share in [0.25, 0.1, 0.02, 0.005, 0.001, 0.0002, 0.00002] {
                    for side in [share, -share] {
                        let candidate = [m[0] - side * d[1], m[1] + side * d[0]];
                        if self.holds(candidate) {
                            return Some(candidate);
                        }
                    }
                }
            }
        }
        None
    }
}

/// Whether the ray from `p` towards +x crosses the chord `a..b`.
fn chord_crosses(p: Vec2, a: Vec2, b: Vec2) -> bool {
    (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
}

/// Whether the same ray crosses the piece an odd number of times between two of
/// its points. While `p` is farther from the chord than the curve can be, the
/// curve can be pulled straight without passing `p`, so the chord answers.
fn crosses(
    piece: &Piece,
    bend: f64,
    p: Vec2,
    (t0, a): (f64, Vec2),
    (t1, b): (f64, Vec2),
    halvings: u32,
) -> bool {
    let off = (t1 - t0) * (t1 - t0) * bend / 8.0;
    // Written so that a value which is not a number ends the split: it compares
    // false at every depth.
    let near = off > 0.0 && off.is_finite() && point_segment_dist(p, a, b) <= off;
    if !near || halvings >= MAX_HALVINGS {
        return chord_crosses(p, a, b);
    }
    let t = 0.5 * (t0 + t1);
    let m = piece.at(t);
    crosses(piece, bend, p, (t0, a), (t, m), halvings + 1)
        ^ crosses(piece, bend, p, (t, m), (t1, b), halvings + 1)
}

/// Signed area of a loop of curves, positive counter-clockwise.
pub fn exact_area<'e>(edges: impl IntoIterator<Item = &'e EdgeGeom>) -> f64 {
    Region::of(edges).signed_area()
}

/// Length of a run of curves to a few percent, read off a handful of points.
pub fn rough_length<'e>(edges: impl IntoIterator<Item = &'e EdgeGeom>) -> f64 {
    const STEPS: usize = 8;
    let along = |p: Piece| -> f64 {
        let at = |k: usize| p.at(k as f64 / STEPS as f64);
        (0..STEPS).map(|k| len(sub(at(k + 1), at(k)))).sum()
    };
    edges.into_iter().flat_map(pieces).map(along).sum()
}

/// For each loop, the smallest strictly larger loop that surrounds it.
pub(crate) fn loop_containers<E: ProfiledEdge>(loops: &[Vec<E>]) -> Vec<Option<usize>> {
    let regions: Vec<Region> = loops
        .iter()
        .map(|l| Region::of(l.iter().map(E::geom)))
        .collect();
    let areas: Vec<f64> = regions.iter().map(|r| r.signed_area().abs()).collect();
    (0..loops.len())
        .map(|i| {
            // Most loops of a drawing are nowhere near each other, and the probe
            // is the costly part, so the boxes are asked first. Overlap is all
            // they can say: a loop that touches its container from within may
            // reach past it by a rounding.
            let own = &regions[i];
            let mut around: Vec<usize> = (0..loops.len())
                .filter(|&j| {
                    let r = &regions[j];
                    j != i
                        && areas[j] * (1.0 - SAME_AREA) > areas[i]
                        && (0..2).all(|k| own.lo[k] <= r.hi[k] && own.hi[k] >= r.lo[k])
                })
                .collect();
            if around.is_empty() {
                return None;
            }
            around.sort_by(|&a, &b| areas[a].total_cmp(&areas[b]));
            let probe = regions[i].probe(loop_centroid(&loops[i]))?;
            around.into_iter().find(|&j| regions[j].holds(probe))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile_loops::{subdivide_loops, BoundaryEdge};

    fn edge(geom: EdgeGeom) -> BoundaryEdge {
        BoundaryEdge {
            geom,
            id: None,
            start_vertex: None,
            end_vertex: None,
        }
    }

    fn poly(pts: &[Vec2]) -> Vec<BoundaryEdge> {
        (0..pts.len())
            .map(|i| {
                edge(EdgeGeom::Line {
                    start: pts[i],
                    end: pts[(i + 1) % pts.len()],
                })
            })
            .collect()
    }

    fn arc(r: f64, a0: f64, a1: f64) -> BoundaryEdge {
        let at = |deg: f64| [r * radians(deg).cos(), r * radians(deg).sin()];
        edge(EdgeGeom::Arc {
            center: [0.0, 0.0],
            radius: r,
            angle_start_deg: a0,
            angle_end_deg: a1,
            ccw: true,
            start: at(a0),
            end: at(a1),
        })
    }

    /// A disc of radius 10 with a flat side, the round part one single arc.
    fn flat_disc() -> Vec<BoundaryEdge> {
        let round = arc(10.0, 30.0, 330.0);
        let c = 10.0 * radians(30.0).cos();
        vec![
            round,
            edge(EdgeGeom::Line {
                start: [c, -5.0],
                end: [c, 5.0],
            }),
        ]
    }

    fn square(x: f64, y: f64, half: f64) -> Vec<BoundaryEdge> {
        poly(&[
            [x - half, y - half],
            [x + half, y - half],
            [x + half, y + half],
            [x - half, y + half],
        ])
    }

    fn loop_exact_area(edges: &[BoundaryEdge]) -> f64 {
        exact_area(edges.iter().map(|e| &e.geom))
    }

    fn loop_holds_point(edges: &[BoundaryEdge], p: Vec2) -> bool {
        Region::of(edges.iter().map(|e| &e.geom)).holds(p)
    }

    #[test]
    fn a_square_under_the_bow_of_one_arc_is_a_hole() {
        // One sample per arc reads the disc as the triangle over its chord
        // ends and the far side of the arc, which leaves this square outside.
        let sub = subdivide_loops(&[flat_disc(), square(0.0, 6.0, 1.0)]);
        assert_eq!(sub, vec![(0, vec![1]), (1, vec![])]);
        // Outside the bow it stays its own area, at any distance.
        for gap in [1.0, 1e-2, 1e-4, 1e-6] {
            let beside = square(0.0, 10.0 + 1.0 + gap, 1.0);
            let sub = subdivide_loops(&[flat_disc(), beside]);
            assert_eq!(sub, vec![(0, vec![]), (1, vec![])], "gap {gap}");
        }
    }

    #[test]
    fn a_loop_that_touches_its_container_from_within_is_its_hole() {
        for past in [-1e-6, 0.0, 1e-6] {
            let c = 10.0 * radians(30.0).cos();
            let sub = subdivide_loops(&[flat_disc(), square(c - 1.0 + past, 0.0, 1.0)]);
            assert_eq!(sub, vec![(0, vec![1]), (1, vec![])], "past {past}");
        }
    }

    #[test]
    fn enclosure_is_decided_by_the_curve_down_to_a_micron_from_it() {
        let disc = flat_disc();
        for k in 0..60 {
            let a = radians(33.0 + 5.0 * k as f64);
            for off in [1e-1, 1e-3, 1e-6] {
                let at = |r: f64| [r * a.cos(), r * a.sin()];
                assert!(loop_holds_point(&disc, at(10.0 - off)), "{k} {off}");
                assert!(!loop_holds_point(&disc, at(10.0 + off)), "{k} {off}");
            }
        }
    }

    #[test]
    fn areas_are_those_of_the_curves() {
        let disc = 100.0 * radians(300.0) / 2.0 + 0.5 * 100.0 * radians(60.0).sin();
        assert!((loop_exact_area(&flat_disc()) - disc).abs() < 1e-9);

        let ellipse = [edge(EdgeGeom::Ellipse {
            center: [1000.0, 2000.0],
            a: 4.0,
            b: 2.0,
            theta: 25.0,
        })];
        let want = 8.0 * std::f64::consts::PI;
        assert!((loop_exact_area(&ellipse) - want).abs() < 1e-9);
        let half = [edge(EdgeGeom::EllipseArc {
            center: [1000.0, 2000.0],
            a: 4.0,
            b: 2.0,
            theta: 25.0,
            angle_start_deg: 90.0,
            angle_end_deg: 270.0,
            ccw: true,
            start: [0.0, 0.0],
            end: [0.0, 0.0],
        })];
        // The chord that closes it runs through the centre and adds nothing.
        assert!((loop_exact_area(&half) - want / 2.0).abs() < 1e-9);

        // Under y = 6 t (1 - t) over x = 3 t (poles in a row in x): area 3.
        let hump = [edge(EdgeGeom::Spline {
            start: [3.0, 0.0],
            c1: [2.0, 2.0],
            c2: [1.0, 2.0],
            end: [0.0, 0.0],
        })];
        assert!((loop_exact_area(&hump) - 3.0).abs() < 1e-12);
    }

    #[test]
    fn a_spline_edge_encloses_up_to_its_own_curve() {
        let hump = vec![
            edge(EdgeGeom::FitSpline {
                poles: vec![[3.0, 0.0], [2.0, 2.0], [1.0, 2.0], [0.0, 0.0]],
                knots: vec![0.0, 1.0],
            }),
            edge(EdgeGeom::Line {
                start: [0.0, 0.0],
                end: [3.0, 0.0],
            }),
        ];
        // The top of the hump is at 1.5.
        assert!(loop_holds_point(&hump, [1.5, 1.5 - 1e-6]));
        assert!(!loop_holds_point(&hump, [1.5, 1.5 + 1e-6]));
    }

    #[test]
    fn one_outline_drawn_twice_does_not_hold_itself() {
        let halves = vec![arc(10.0, 0.0, 180.0), arc(10.0, 180.0, 360.0)];
        let thirds = vec![
            arc(10.0, 10.0, 130.0),
            arc(10.0, 130.0, 250.0),
            arc(10.0, 250.0, 370.0),
        ];
        let sub = subdivide_loops(&[halves, thirds]);
        assert_eq!(sub, vec![(0, vec![]), (1, vec![])]);
    }

    #[test]
    fn a_thin_crescent_is_not_a_hole_of_the_disc_it_borders() {
        // Its centroid sits in the disc or in its own hollow; the probe has to
        // step off the arc by less than the crescent is wide.
        let disc = vec![arc(10.0, 0.0, 180.0), arc(10.0, 180.0, 360.0)];
        let outer = arc(10.001, 0.0, 180.0);
        let inner = arc(10.0, 0.0, 180.0);
        let EdgeGeom::Arc { center, radius, .. } = inner.geom else {
            unreachable!()
        };
        let crescent = vec![
            outer,
            edge(EdgeGeom::Line {
                start: [-10.001, 0.0],
                end: [-10.0, 0.0],
            }),
            edge(EdgeGeom::Arc {
                center,
                radius,
                angle_start_deg: 180.0,
                angle_end_deg: 0.0,
                ccw: false,
                start: [-10.0, 0.0],
                end: [10.0, 0.0],
            }),
            edge(EdgeGeom::Line {
                start: [10.0, 0.0],
                end: [10.001, 0.0],
            }),
        ];
        let sub = subdivide_loops(&[disc, crescent]);
        assert_eq!(sub, vec![(0, vec![]), (1, vec![])]);
    }
}

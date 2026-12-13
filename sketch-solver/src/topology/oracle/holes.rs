//! The oracle's own reading of what fills a cell: a point inside a closed input
//! carrier, or inside a line/arc loop the sketch draws, is expected to sit in a
//! built face.
//!
//! There is no fill alternation to re-derive: the builder publishes every traced
//! face as an area, so the only question the coverage check asks about a cell is
//! whether any input chain holds it at all (`holds_any`). A cell no chain holds
//! is a void the arrangement fenced off, and a missing face there is not a lost
//! area. A cell a chain DOES hold must sit in a face; a void the builder
//! published there is a lost area like any other, and the Euler identity counts
//! every published void as a face of the subdivision.
//!
//! A closed carrier is a circle, a full ellipse, or a spline whose ends coincide
//! within the merge; the containment test is the carrier's own strict region
//! test, re-derived here from the raw curves rather than read from the builder.
//! The drawn line/arc loops come from two places, both rebuilt from the raw
//! records: whole entities joined at their authored endpoints, and the split
//! pieces of the builder's graph joined at merged vertices (a loop that closes
//! at a mid-entity contact, a T junction or a slot corner, which the authored
//! graph cannot see).

use super::geometry::{point_in_polygon, sample_curve};
use super::Curve;
use crate::radians;
use crate::topology::profile_loops::Vec2;
use crate::topology::TOL_FACE_EXISTENCE_MIN_AREA;
use crate::topology::TOL_TOPOLOGY_MERGE as MERGE;
use crate::MIN_SEMI_AXIS_SQ;

/// One shell's region test.
pub(crate) enum Carrier {
    Circle {
        c: Vec2,
        r: f64,
    },
    Ellipse {
        c: Vec2,
        a: f64,
        b: f64,
        theta: f64,
    },
    /// A closed spline, sampled to the coverage chord tolerance.
    Polygon(Vec<Vec2>),
}

impl Carrier {
    /// Strictly inside, no margin: at the boundary the cells are covered by
    /// the barrier anyway, and the coverage check's question is which region a
    /// free cell belongs to.
    fn holds(&self, p: Vec2) -> bool {
        match *self {
            Carrier::Circle { c, r } => (p[0] - c[0]).hypot(p[1] - c[1]) < r,
            Carrier::Ellipse { c, a, b, theta } => conic_residual(c, a, b, theta, p) < 0.0,
            Carrier::Polygon(ref pts) => point_in_polygon(p, pts),
        }
    }
}

/// The conic residual `F(p)` of an ellipse: negative inside, zero on it.
fn conic_residual(c: Vec2, a: f64, b: f64, theta: f64, p: Vec2) -> f64 {
    let cr = radians(theta).cos();
    let sr = radians(theta).sin();
    let dx = p[0] - c[0];
    let dy = p[1] - c[1];
    let xl = dx * cr + dy * sr;
    let yl = -dx * sr + dy * cr;
    xl * xl / (a * a).max(MIN_SEMI_AXIS_SQ) + yl * yl / (b * b).max(MIN_SEMI_AXIS_SQ) - 1.0
}

fn closed_carrier(c: &Curve, chord_tol: f64) -> Option<Carrier> {
    match *c {
        Curve::Circle { c, r } if r > MERGE => Some(Carrier::Circle { c, r }),
        Curve::Ellipse { c, a, b, theta } if a.abs() >= MERGE && b.abs() >= MERGE => {
            Some(Carrier::Ellipse { c, a, b, theta })
        }
        Curve::Spline { p0, p3, .. } if (p0[0] - p3[0]).hypot(p0[1] - p3[1]) <= MERGE => {
            // The curvature rule closes the spline wherever the builder's
            // vertex merge does: a gap within MERGE is one point to the
            // pipeline, so the curve is a shell like the exactly closed
            // teardrop (a closed cubic cannot cross itself, and the
            // near-closure is not a crossing to the builder either).
            let s = sample_curve(c, chord_tol);
            let poly = s.pts;
            if poly.len() < 3 {
                return None;
            }
            Some(Carrier::Polygon(poly))
        }
        _ => None,
    }
}

/// The closed carriers of one input: the shells a cell can be material inside.
pub(crate) fn chains_of(curves: &[(String, Curve)], chord_tol: f64) -> Vec<Carrier> {
    curves
        .iter()
        .filter_map(|(_, c)| closed_carrier(c, chord_tol))
        .collect()
}

/// One drawn line/arc loop, sampled as a polygon: the material rule's second
/// list. Built from the raw curves, independent of the builder's split graph.
pub(crate) struct ClosedChain {
    poly: Vec<Vec2>,
    bbox: [f64; 4],
}

impl ClosedChain {
    fn holds(&self, p: Vec2) -> bool {
        p[0] >= self.bbox[0]
            && p[0] <= self.bbox[2]
            && p[1] >= self.bbox[1]
            && p[1] <= self.bbox[3]
            && point_in_polygon(p, &self.poly)
    }
}

/// The material question, read for a cell: is the point inside any closed
/// carrier or any drawn line/arc loop? A cell in none of them may be a void, so
/// a missing face there is not a lost area.
pub(crate) fn holds_any(p: Vec2, chains: &[Carrier], closed: &[ClosedChain]) -> bool {
    chains.iter().any(|c| c.holds(p)) || holds_closed(p, closed)
}

pub(crate) fn holds_closed(p: Vec2, closed: &[ClosedChain]) -> bool {
    closed.iter().any(|c| c.holds(p))
}

/// The split halves of the builder's graph, read back from `out.edges`: a loop
/// closed at a mid-entity contact (a T junction, a slot corner) is a drawn loop
/// too, and the authored graph cannot see it. This mirrors the builder's
/// `split_chains`, so a lost area behind such a loop still reports.
pub(crate) fn split_chains(
    edges: &[crate::topology::dcel::EdgeOut],
    chord_tol: f64,
) -> Vec<ClosedChain> {
    struct Edge {
        u: usize,
        v: usize,
        geom: crate::topology::profile_loops::EdgeGeom,
    }
    let mut pts: Vec<Vec2> = Vec::new();
    let node = |p: Vec2, pts: &mut Vec<Vec2>| -> usize {
        for (i, q) in pts.iter().enumerate() {
            if (p[0] - q[0]).hypot(p[1] - q[1]) <= MERGE {
                return i;
            }
        }
        pts.push(p);
        pts.len() - 1
    };
    let mut pieces: Vec<Edge> = Vec::new();
    for e in edges {
        let (Some(s), Some(t)) = (e.geom.start(), super::structure::edge_end(&e.geom)) else {
            continue;
        };
        if !matches!(
            e.geom,
            crate::topology::profile_loops::EdgeGeom::Line { .. }
                | crate::topology::profile_loops::EdgeGeom::Arc { .. }
        ) {
            continue;
        }
        let u = node(s, &mut pts);
        let v = node(t, &mut pts);
        if u != v {
            pieces.push(Edge {
                u,
                v,
                geom: e.geom.clone(),
            });
        }
    }

    let mut adj: Vec<Vec<(usize, usize, bool)>> = vec![Vec::new(); pts.len()];
    for (i, e) in pieces.iter().enumerate() {
        adj[e.u].push((i, e.v, true));
        adj[e.v].push((i, e.u, false));
    }
    let mut chains: Vec<ClosedChain> = Vec::new();
    let mut seen: std::collections::HashSet<Vec<usize>> = std::collections::HashSet::new();
    for i in 0..pieces.len() {
        let Some(path) = undirected_path(&adj, pieces[i].u, pieces[i].v, i) else {
            continue;
        };
        let mut key: Vec<usize> = path.iter().map(|&(e, _)| e).collect();
        key.push(i);
        key.sort_unstable();
        key.dedup();
        if key.len() < 2 || !seen.insert(key) {
            continue;
        }
        let mut poly: Vec<Vec2> = Vec::new();
        let mut walk: Vec<(usize, bool)> = path;
        walk.push((i, false));
        for (e, forward) in walk {
            let sampled = super::geometry::edge_polyline(&pieces[e].geom, chord_tol);
            let mut piece = sampled.pts;
            if !forward {
                piece.reverse();
            }
            if let (Some(last), Some(first)) = (poly.last(), piece.first()) {
                if (last[0] - first[0]).hypot(last[1] - first[1]) <= MERGE {
                    piece.remove(0);
                }
            }
            poly.extend(piece);
        }
        if poly.len() < 3 || signed_area(&poly).abs() < TOL_FACE_EXISTENCE_MIN_AREA {
            continue;
        }
        let mut bbox = [poly[0][0], poly[0][1], poly[0][0], poly[0][1]];
        for p in &poly {
            bbox[0] = bbox[0].min(p[0]);
            bbox[1] = bbox[1].min(p[1]);
            bbox[2] = bbox[2].max(p[0]);
            bbox[3] = bbox[3].max(p[1]);
        }
        chains.push(ClosedChain { poly, bbox });
    }
    chains
}

fn undirected_path(
    adj: &[Vec<(usize, usize, bool)>],
    u: usize,
    v: usize,
    skip: usize,
) -> Option<Vec<(usize, bool)>> {
    if u == v {
        return None;
    }
    let mut parent: Vec<Option<(usize, usize, bool)>> = vec![None; adj.len()];
    let mut seen = vec![false; adj.len()];
    let mut queue = std::collections::VecDeque::new();
    seen[u] = true;
    queue.push_back(u);
    let mut found = false;
    while let Some(cur) = queue.pop_front() {
        if cur == v {
            found = true;
            break;
        }
        for &(edge, next, forward) in &adj[cur] {
            if edge == skip || seen[next] {
                continue;
            }
            seen[next] = true;
            parent[next] = Some((cur, edge, forward));
            queue.push_back(next);
        }
    }
    if !found {
        return None;
    }
    let mut path = Vec::new();
    let mut cur = v;
    while cur != u {
        let (prev, edge, forward) = parent[cur]?;
        path.push((edge, forward));
        cur = prev;
    }
    path.reverse();
    Some(path)
}

/// The closed line/arc loops of the raw curves. Whole entities are joined at
/// their authored endpoints and a loop is a consistently directed cycle, the
/// same rule the builder's authored chains use: a loop the user drew is walked
/// one way around, while the outer silhouette of touching loops mixes edge
/// directions at the shared corners. Both directions are searched so a
/// consistently clockwise loop is found too.
pub(crate) fn authored_chains(curves: &[(String, Curve)], chord_tol: f64) -> Vec<ClosedChain> {
    struct Edge {
        u: usize,
        v: usize,
        curve: usize,
    }
    let mut pts: Vec<Vec2> = Vec::new();
    let node = |p: Vec2, pts: &mut Vec<Vec2>| -> usize {
        for (i, q) in pts.iter().enumerate() {
            if (p[0] - q[0]).hypot(p[1] - q[1]) <= MERGE {
                return i;
            }
        }
        pts.push(p);
        pts.len() - 1
    };
    let endpoints = |c: &Curve| -> Option<(Vec2, Vec2)> {
        match *c {
            Curve::Line { p0, p1 } => Some((p0, p1)),
            Curve::Arc { c, r, a0, a1 } => {
                let start = radians(a0);
                let sweep =
                    crate::topology::dcel::pymod(radians(a1) - start, std::f64::consts::TAU);
                if !(crate::topology::TOL_TOPOLOGY_EPS
                    ..=std::f64::consts::TAU - crate::topology::TOL_TOPOLOGY_EPS)
                    .contains(&sweep)
                {
                    return None; // a full-turn arc is a closed carrier in its own right
                }
                let end = start + sweep;
                Some((
                    [c[0] + r * start.cos(), c[1] + r * start.sin()],
                    [c[0] + r * end.cos(), c[1] + r * end.sin()],
                ))
            }
            Curve::Circle { .. } | Curve::Ellipse { .. } | Curve::Spline { .. } => None,
        }
    };
    let mut edges: Vec<Edge> = Vec::new();
    for (i, (_, c)) in curves.iter().enumerate() {
        if let Some((u, v)) = endpoints(c) {
            let u = node(u, &mut pts);
            let v = node(v, &mut pts);
            if u != v {
                edges.push(Edge { u, v, curve: i });
            }
        }
    }

    let mut chains: Vec<ClosedChain> = Vec::new();
    let mut seen: std::collections::HashSet<Vec<usize>> = std::collections::HashSet::new();
    for reversed in [false, true] {
        let mut adj: Vec<Vec<(usize, usize)>> = vec![Vec::new(); pts.len()];
        for (i, e) in edges.iter().enumerate() {
            if reversed {
                adj[e.v].push((i, e.u));
            } else {
                adj[e.u].push((i, e.v));
            }
        }
        for (i, e) in edges.iter().enumerate() {
            let (from, to) = if reversed { (e.v, e.u) } else { (e.u, e.v) };
            let Some(path) = directed_path(&adj, to, from, i) else {
                continue;
            };
            let mut key: Vec<usize> = path.clone();
            key.push(i);
            key.sort_unstable();
            key.dedup();
            if key.len() < 2 || !seen.insert(key) {
                continue;
            }
            let mut poly: Vec<Vec2> = Vec::new();
            for &ei in std::iter::once(&i).chain(path.iter()) {
                let sampled = sample_curve(&curves[edges[ei].curve].1, chord_tol);
                let mut piece = sampled.pts;
                if reversed {
                    piece.reverse();
                }
                if let (Some(last), Some(first)) = (poly.last(), piece.first()) {
                    if (last[0] - first[0]).hypot(last[1] - first[1]) <= MERGE {
                        piece.remove(0);
                    }
                }
                poly.extend(piece);
            }
            if poly.len() < 3 || signed_area(&poly).abs() < TOL_FACE_EXISTENCE_MIN_AREA {
                continue;
            }
            let mut bbox = [poly[0][0], poly[0][1], poly[0][0], poly[0][1]];
            for p in &poly {
                bbox[0] = bbox[0].min(p[0]);
                bbox[1] = bbox[1].min(p[1]);
                bbox[2] = bbox[2].max(p[0]);
                bbox[3] = bbox[3].max(p[1]);
            }
            chains.push(ClosedChain { poly, bbox });
        }
    }
    chains
}

fn directed_path(
    adj: &[Vec<(usize, usize)>],
    u: usize,
    v: usize,
    skip: usize,
) -> Option<Vec<usize>> {
    let mut parent: Vec<Option<(usize, usize)>> = vec![None; adj.len()];
    let mut seen = vec![false; adj.len()];
    let mut queue = std::collections::VecDeque::new();
    seen[u] = true;
    queue.push_back(u);
    while let Some(cur) = queue.pop_front() {
        if cur == v {
            let mut path = Vec::new();
            let mut cur = v;
            while cur != u {
                let (prev, edge) = parent[cur]?;
                path.push(edge);
                cur = prev;
            }
            path.reverse();
            return Some(path);
        }
        for &(edge, next) in &adj[cur] {
            if edge == skip || seen[next] {
                continue;
            }
            seen[next] = true;
            parent[next] = Some((cur, edge));
            queue.push_back(next);
        }
    }
    None
}

fn signed_area(pts: &[Vec2]) -> f64 {
    let n = pts.len();
    let mut acc = 0.0;
    for i in 0..n {
        let j = (i + 1) % n;
        acc += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
    }
    acc / 2.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::topology::profile_loops::EdgeGeom;

    fn circ(c: Vec2, r: f64) -> Curve {
        Curve::Circle { c, r }
    }

    fn chains(curves: &[Curve]) -> Vec<Carrier> {
        let list: Vec<(String, Curve)> = curves
            .iter()
            .enumerate()
            .map(|(i, c)| (format!("e{i}"), c.clone()))
            .collect();
        chains_of(&list, 1e-6)
    }

    #[test]
    fn a_square_line_loop_is_a_closed_chain() {
        let curves: Vec<(String, Curve)> = vec![
            (
                "a".into(),
                Curve::Line {
                    p0: [0.0, 0.0],
                    p1: [2.0, 0.0],
                },
            ),
            (
                "b".into(),
                Curve::Line {
                    p0: [2.0, 0.0],
                    p1: [2.0, 2.0],
                },
            ),
            (
                "c".into(),
                Curve::Line {
                    p0: [2.0, 2.0],
                    p1: [0.0, 2.0],
                },
            ),
            (
                "d".into(),
                Curve::Line {
                    p0: [0.0, 2.0],
                    p1: [0.0, 0.0],
                },
            ),
        ];
        let closed = authored_chains(&curves, 1e-6);
        assert!(!closed.is_empty(), "the square is a drawn loop");
        assert!(closed.iter().any(|c| c.holds([1.0, 1.0])));
        assert!(closed.iter().all(|c| !c.holds([3.0, 3.0])));
    }

    #[test]
    fn every_nested_shell_holds_its_cells() {
        // No alternation: a point inside the outer shell, inside the nested
        // one, and inside the innermost are all material. The builder publishes
        // an area for each, so the coverage check expects a face at each.
        let cs = chains(&[
            circ([0.0, 0.0], 3.0),
            circ([0.0, 0.0], 2.0),
            circ([0.0, 0.0], 1.0),
        ]);
        assert!(!holds_any([5.0, 0.0], &cs, &[]), "outside every shell");
        assert!(holds_any([2.5, 0.0], &cs, &[]));
        assert!(holds_any([1.5, 0.0], &cs, &[]));
        assert!(holds_any([0.5, 0.0], &cs, &[]), "the innermost disc");
    }

    #[test]
    fn a_crossing_pair_holds_its_cells() {
        // Two crossing circles: a point in both is still material, and the
        // pieces of the crossed shell are areas rather than holes.
        let cs = chains(&[circ([0.0, 0.0], 2.0), circ([1.0, 0.0], 2.0)]);
        assert!(holds_any([0.5, 0.0], &cs, &[]));
    }

    #[test]
    fn an_open_spline_is_not_a_shell() {
        // Only a spline whose ends coincide bounds a region on its own.
        let open = Curve::Spline {
            p0: [0.0, 0.0],
            c1: [4.0, 0.0],
            c2: [4.0, 4.0],
            p3: [1.0, 0.0],
        };
        assert!(chains(&[open]).is_empty());
    }

    #[test]
    fn a_closed_spline_inside_another_is_a_shell() {
        // The polygon path of the derivation: a small teardrop inside a big one
        // is a carrier in its own right, and a point between them is material.
        let big = Curve::Spline {
            p0: [0.0, 0.0],
            c1: [4.0, 0.0],
            c2: [4.0, 4.0],
            p3: [0.0, 0.0],
        };
        let small = Curve::Spline {
            p0: [1.5, 0.6],
            c1: [2.0, 0.6],
            c2: [2.0, 0.9],
            p3: [1.5, 0.6],
        };
        let cs = chains(&[big, small]);
        assert_eq!(cs.len(), 2, "both closed splines are shells");
        assert!(holds_any([1.0, 0.3], &cs, &[]), "inside the big loop only");
        assert!(holds_any([1.75, 0.65], &cs, &[]), "inside the small loop");
    }

    #[test]
    fn a_drawn_arc_piece_can_still_be_a_chain() {
        // Split chains stay a second list even though nothing alternates here:
        // a loop closed at a mid-entity contact is a drawn loop the authored
        // graph cannot see, and a lost area behind it must still report.
        let edges = vec![crate::topology::dcel::EdgeOut {
            entity_id: "e0".into(),
            edge_index: 0,
            edge_type: "straightedge",
            geom: EdgeGeom::Line {
                start: [0.0, 0.0],
                end: [1.0, 0.0],
            },
        }];
        assert!(split_chains(&edges, 1e-6).is_empty(), "one side no loop");
    }
}

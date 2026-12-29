use std::collections::{HashMap, HashSet};

use geom_core::loop_region::{exact_area, rough_length};

use super::super::profile_loops::{subdivide_loops, BoundaryEdge, EdgeGeom};
use super::super::{TOL_FACE_EXISTENCE_MIN_AREA, TOL_TOPOLOGY_EPS, TOL_TOPOLOGY_MERGE as MERGE};
use super::build::{bend, depart, HalfEdge};
use super::unclear::unclear_areas;
use super::{dedup, EdgeOut, Split, SurfaceOut, TopoEntity, UnclearArea, Verts};

/// Signed area of a walk, that of its curves: a thin face between two arcs has
/// less area than a polygon through them is wrong by, and its sign decides
/// whether it is a face at all.
pub(super) fn face_area(cycle: &[usize], hes: &[HalfEdge], verts: &Verts) -> f64 {
    let known = |i: &usize| verts.get(&hes[*i].0).is_some();
    if !cycle.iter().all(known) {
        return 0.0; // an edge naming an unknown vertex encloses nothing
    }
    exact_area(cycle.iter().map(|&i| &hes[i].2))
}

/// Whether a loop bounds an area at all. Between two copies of one curve there
/// is none, and what the subtraction leaves there is rounding, which grows with
/// the sketch: a fixed floor on the area lets it through in a large one. The mean
/// width, twice the area over the length, does not grow like that.
fn encloses(cycle: &[usize], hes: &[HalfEdge], verts: &Verts) -> bool {
    let area = face_area(cycle, hes, verts);
    let length = rough_length(cycle.iter().map(|&i| &hes[i].2));
    area > TOL_FACE_EXISTENCE_MIN_AREA && 2.0 * area > TOL_TOPOLOGY_EPS * length
}

/// Departure angles within this many radians of each other are the same
/// direction to the trace's resolution: at a tangency cusp the first derivative
/// cannot separate the edges, and only curvature can.
const ANGLE_TIE: f64 = 1e-7;

/// Quantise a departure angle into the tie window. A NaN angle (a poisoned
/// param that reached the geometry pass) has no direction to order by, so it
/// sorts before every real angle rather than comparing equal to everything the
/// way a raw `partial_cmp` would.
fn angle_bucket(angle: f64) -> i64 {
    if angle.is_nan() {
        return i64::MIN;
    }
    (angle / ANGLE_TIE).round() as i64
}

/// Total order for one vertex's departure fan: quantised angle, then signed
/// curvature, then the edge's own rank (see `edge_rank`). Quantising first is
/// what makes the key a genuine total order: comparing raw angles inside an
/// epsilon window is intransitive (a ~ b, b ~ c, but a not~ c), so the sorted fan
/// depended on the input permutation and could misorder `next_he` at a cusp. The
/// rank is unique at a vertex, so even identical (angle, curvature) pairs are
/// fully determined.
///
/// Accepted edge behaviour: buckets are equal only when both angles round to
/// the same multiple of ANGLE_TIE, so a pair inside the window but straddling a
/// half-bucket boundary (angular mismatch within roughly 5e-8 to 1e-7) is
/// ordered by raw angle and the curvature tie-break never runs, where the old
/// epsilon-window comparator ordered it by curvature. Deterministic and
/// intended; a bucket-edge change shows up in the straddle test.
fn departure_order(a: &(f64, f64, i64), b: &(f64, f64, i64)) -> std::cmp::Ordering {
    angle_bucket(a.0)
        .cmp(&angle_bucket(b.0))
        .then_with(|| a.1.total_cmp(&b.1))
        .then_with(|| a.2.cmp(&b.2))
}

/// The last word between two curves that leave a vertex as one: a curve drawn
/// twice. The copies lie side by side, so whichever is left of the other seen
/// from one end is right of it seen from the other end. Counting them the same
/// way at both ends would cross them over and join the areas on their two sides.
fn edge_rank(i: usize, hes: &[HalfEdge]) -> i64 {
    let edge = (i / 2) as i64 + 1;
    if hes[i].0 <= hes[i].1 {
        edge
    } else {
        -edge
    }
}

fn boundary_edge(eg: &EdgeGeom, id: &str, v0: &str, v1: &str) -> BoundaryEdge {
    BoundaryEdge {
        geom: eg.clone(),
        id: Some(id.to_string()),
        start_vertex: Some(v0.to_string()),
        end_vertex: Some(v1.to_string()),
    }
}

/// The closed loops of a face cycle, with every edge it runs in both directions
/// taken out, so none of them runs along an edge twice.
///
/// Both sides of such an edge look at the same face, so it is a bridge and
/// bounds nothing. A dangling curve (a centre-to-rim line, for example) is
/// walked out and back at once: a zero-width slit that OCC cannot build a face
/// from and that reads to the user as a "thin plane". A line that ties an island
/// to the outline comes back only after the walk round the island. Taking the
/// bridges out leaves what they tied together: the outline and, walked
/// clockwise, the islands.
///
/// Out and back nest like brackets, and then it does not matter which bridge
/// goes first. They interleave when the walk crossed itself, at a vertex whose
/// half-edges lie closer together than their order can be told. The shortest
/// doubled edge goes first then: the choice must not depend on where the walk
/// started, or the areas would change with the order the sketch is drawn in.
/// Two doubled edges between the same two vertices still tie, and then the
/// drawing order decides which area gets the sliver between them.
fn bounding_loops(cycle: &[usize], hes: &[HalfEdge], verts: &Verts) -> Vec<Vec<usize>> {
    let place = |e: usize| -> [f64; 3] {
        let (from, to, _) = &hes[e];
        match (verts.get(from), verts.get(to)) {
            (Some(p), Some(q)) => [(p[0] - q[0]).hypot(p[1] - q[1]), p[0] + q[0], p[1] + q[1]],
            _ => [f64::INFINITY; 3],
        }
    };
    let walked: HashMap<usize, usize> = cycle.iter().enumerate().map(|(i, &e)| (e, i)).collect();
    let bridge = cycle
        .iter()
        .enumerate()
        .filter_map(|(i, &e)| Some((i, *walked.get(&(e ^ 1))?)))
        .filter(|&(i, back)| i < back)
        .min_by(|&(a, _), &(b, _)| {
            let (pa, pb) = (place(cycle[a]), place(cycle[b]));
            let by_part = pa.iter().zip(&pb).map(|(x, y)| x.total_cmp(y));
            by_part.fold(std::cmp::Ordering::Equal, |so_far, next| so_far.then(next))
        });
    let Some((out, back)) = bridge else {
        return if cycle.is_empty() {
            vec![]
        } else {
            vec![cycle.to_vec()]
        };
    };
    let around = [&cycle[..out], &cycle[back + 1..]].concat();
    let mut loops = bounding_loops(&around, hes, verts);
    loops.extend(bounding_loops(&cycle[out + 1..back], hes, verts));
    loops
}

#[derive(Default)]
pub(super) struct Traced {
    pub surfaces: Vec<SurfaceOut>,
    pub unclear: Vec<UnclearArea>,
}

/// Every bounded face of the half-edge graph, in half-edge order.
pub(super) fn trace_face_cycles(hes: &[HalfEdge], he_eid: &[String], verts: &Verts) -> Traced {
    let mut traced = Traced::default();
    if hes.is_empty() {
        return traced;
    }

    type Departure = ((f64, f64, i64), usize);
    let mut out_map: HashMap<String, Vec<Departure>> = HashMap::new();
    for (i, (vf, _, eg)) in hes.iter().enumerate() {
        let angle = depart(eg);
        // Canonicalise the atan2 branch cut at the -x axis. A departure within
        // TOL_TOPOLOGY_EPS of -x reports +PI (a line, y = +0) or -PI+eps (an
        // arc, whose tangent carries a -0/negative y from rounding): the same
        // direction on opposite sides of the cut. Quantised raw they land in
        // opposite buckets and opposite fan ends, so a tangency cusp's next_he
        // mis-links and the face between the two edges is dropped. Snapping
        // both to +PI puts the cusp in one bucket, where the curvature
        // tie-break orders it.
        let angle = if (std::f64::consts::PI - angle).abs() <= TOL_TOPOLOGY_EPS
            || (std::f64::consts::PI + angle).abs() <= TOL_TOPOLOGY_EPS
        {
            std::f64::consts::PI
        } else {
            angle
        };
        out_map
            .entry(vf.clone())
            .or_default()
            .push(((angle, bend(eg), edge_rank(i, hes)), i));
    }
    for outs in out_map.values_mut() {
        // Order CCW by departure angle. Two edges that leave along the same
        // tangent (a tangency cusp) have effectively equal angles that the
        // first derivative cannot separate, so the tie goes to signed curvature
        // (the right-bending edge precedes the left-bending one). See
        // `departure_order` for why the angle is quantised first: a NaN angle
        // or curvature falls back to a deterministic position instead of an
        // unordered fan, which would be a lost face.
        outs.sort_by(|(a, ia), (b, ib)| {
            // Two near-parallel curves between the same pair of vertices are
            // copies lying side by side (or the two sides of a thin lens), not a
            // tangency cusp: order them by edge rank so the order is consistent
            // at both ends even when the angle straddles a bucket boundary.
            let same_twin = hes[*ia].1 == hes[*ib].1
                && (a.0 - b.0).abs() <= ANGLE_TIE
                && (a.1 - b.1).abs() <= 1e-5 * (1.0 + a.1.abs().max(b.1.abs()));
            if same_twin {
                return a.2.cmp(&b.2);
            }
            departure_order(a, b)
        });
    }

    debug_assert!(
        (0..hes.len()).step_by(2).all(|i| {
            let t = i ^ 1;
            hes[i].0 == hes[t].1 && hes[i].1 == hes[t].0
        }),
        "half-edge twin invariant violated"
    );

    let mut next_he: HashMap<usize, usize> = HashMap::new();
    for outs in out_map.values() {
        let k = outs.len();
        if k == 0 {
            continue;
        }
        for pos in 0..k {
            let i = outs[pos].1;
            let ti = i ^ 1;
            let prev = ((pos as i64 - 1).rem_euclid(k as i64)) as usize;
            next_he.insert(ti, outs[prev].1);
        }
    }

    let mut visited: HashSet<usize> = HashSet::new();
    let mut walk_of: Vec<usize> = vec![0; hes.len()];
    for start in 0..hes.len() {
        if visited.contains(&start) || !next_he.contains_key(&start) {
            continue;
        }
        let mut cycle: Vec<usize> = Vec::new();
        let mut cur = start;
        while !visited.contains(&cur) && next_he.contains_key(&cur) {
            visited.insert(cur);
            walk_of[cur] = start;
            cycle.push(cur);
            cur = next_he[&cur];
            if cur == start {
                break;
            }
        }
        if !cycle.is_empty() && cur == start {
            // Each loop is judged alone, not the walk: where two curves lie on
            // each other the walk crosses over, and one walk then holds an area
            // and the outer side of the drawing, which cancel.
            //
            // A single surviving side is a self-loop piece whose two ends are
            // the same vertex: a spline lobe between a self-crossing's
            // parameters. The area gate is what filters a degenerate one, not
            // the length.
            let mut loops = bounding_loops(&cycle, hes, verts);
            loops.retain(|cycle| encloses(cycle, hes, verts));
            for cycle in loops {
                let boundary: Vec<BoundaryEdge> = cycle
                    .iter()
                    .map(|&i| boundary_edge(&hes[i].2, &he_eid[i], &hes[i].0, &hes[i].1))
                    .collect();
                let face_entity_ids: Vec<String> =
                    cycle.iter().map(|&i| he_eid[i].clone()).collect();
                traced.surfaces.push(SurfaceOut {
                    boundary,
                    face_entity_ids,
                    holes: vec![],
                });
            }
        }
    }

    traced.unclear = unclear_areas(hes, he_eid, &walk_of, verts);
    traced
}

fn circle_arcs(cx: f64, cy: f64, r: f64, eid: &str) -> Vec<BoundaryEdge> {
    vec![
        BoundaryEdge {
            geom: EdgeGeom::Arc {
                center: [cx, cy],
                radius: r,
                angle_start_deg: 0.0,
                angle_end_deg: 180.0,
                ccw: true,
                start: [cx + r, cy],
                end: [cx - r, cy],
            },
            id: Some(eid.to_string()),
            start_vertex: None,
            end_vertex: None,
        },
        BoundaryEdge {
            geom: EdgeGeom::Arc {
                center: [cx, cy],
                radius: r,
                angle_start_deg: 180.0,
                angle_end_deg: 360.0,
                ccw: true,
                start: [cx - r, cy],
                end: [cx + r, cy],
            },
            id: Some(eid.to_string()),
            start_vertex: None,
            end_vertex: None,
        },
    ]
}

// A whole closed curve becomes its own face only when nothing subdivides it.
// `max_keep` is the largest split count that still counts as "undivided"; each
// entity that passes maps to its boundary loop (or `None` to skip).
fn build_standalone<F>(
    entities: &[(String, TopoEntity)],
    splits: &HashMap<String, Vec<Split>>,
    max_keep: usize,
    mut boundary_of: F,
) -> Vec<SurfaceOut>
where
    F: FnMut(&str, &TopoEntity) -> Option<Vec<BoundaryEdge>>,
{
    let empty: Vec<Split> = Vec::new();
    let mut surfaces = Vec::new();
    for (eid, e) in entities {
        if dedup(splits.get(eid).unwrap_or(&empty)).len() > max_keep {
            continue;
        }
        if let Some(boundary) = boundary_of(eid, e) {
            surfaces.push(SurfaceOut {
                boundary,
                face_entity_ids: vec![eid.clone()],
                holes: vec![],
            });
        }
    }
    surfaces
}

pub(super) fn build_standalone_surfaces(
    circles: &[(String, TopoEntity)],
    splits: &HashMap<String, Vec<Split>>,
) -> Vec<SurfaceOut> {
    build_standalone(circles, splits, 1, |eid, e| {
        let TopoEntity::Circle { center, radius, .. } = *e else {
            return None;
        };
        Some(circle_arcs(center[0], center[1], radius, eid))
    })
}

pub(super) fn build_standalone_ellipses(
    ellipses: &[(String, TopoEntity)],
    splits: &HashMap<String, Vec<Split>>,
) -> Vec<SurfaceOut> {
    let mut seen: Vec<[f64; 5]> = Vec::new();
    build_standalone(ellipses, splits, 1, move |eid, e| {
        let TopoEntity::Ellipse {
            center,
            a,
            b,
            theta,
            ..
        } = *e
        else {
            return None;
        };
        // A degenerate ellipse (near-zero semi-axis) bounds no area; never a face.
        if a.abs() < MERGE || b.abs() < MERGE {
            return None;
        }
        let theta = theta.unwrap_or(0.0);
        let key = [center[0], center[1], a, b, theta];
        if seen
            .iter()
            .any(|k| k.iter().zip(key.iter()).all(|(v, w)| (v - w).abs() < MERGE))
        {
            return None;
        }
        seen.push(key);
        Some(vec![BoundaryEdge {
            geom: EdgeGeom::Ellipse {
                center: [center[0], center[1]],
                a,
                b,
                theta,
            },
            id: Some(eid.to_string()),
            start_vertex: None,
            end_vertex: None,
        }])
    })
}

pub(super) fn build_standalone_splines(
    splines: &[(String, TopoEntity)],
    splits: &HashMap<String, Vec<Split>>,
    verts: &mut Verts,
) -> Vec<SurfaceOut> {
    build_standalone(splines, splits, 2, |eid, e| {
        let TopoEntity::Spline {
            start, c1, c2, end, ..
        } = *e
        else {
            return None;
        };
        let v0 = verts.vid(start);
        let v1 = verts.vid(end);
        if v0 != v1 {
            return None; // open spline: only closes a loop with other edges
        }
        Some(vec![BoundaryEdge {
            geom: EdgeGeom::Spline { start, end, c1, c2 },
            id: Some(eid.to_string()),
            start_vertex: Some(v0.clone()),
            end_vertex: Some(v1),
        }])
    })
}

/// A closed fit spline with no real splits is its own area. Its chain is one
/// boundary edge, so the OCC writer builds one B-spline and the area is the
/// chain's shoelace.
pub(super) fn build_standalone_fit_splines(
    fit_splines: &[(String, TopoEntity)],
    splits: &HashMap<String, Vec<Split>>,
    verts: &mut Verts,
) -> Vec<SurfaceOut> {
    build_standalone(fit_splines, splits, 2, |eid, e| {
        let TopoEntity::FitSpline { curve, .. } = e else {
            return None;
        };
        let u0 = curve.knots()[0];
        let u1 = curve.knots()[curve.point_count() - 1];
        let v0 = verts.vid(curve.eval(u0));
        let v1 = verts.vid(curve.eval(u1));
        if v0 != v1 {
            return None;
        }
        let (poles, knots) = curve.sub_chain(u0, u1);
        let mut edge = BoundaryEdge {
            geom: EdgeGeom::FitSpline { poles, knots },
            id: Some(eid.to_string()),
            start_vertex: Some(v0),
            end_vertex: Some(v1),
        };
        // Standalone loops are published CCW like the circle pass, so the
        // oracle's signed-area check reads a positive face.
        if exact_area([&edge.geom]) < 0.0 {
            edge.geom = super::build::rev(&edge.geom);
        }
        Some(vec![edge])
    })
}

/// The vertices a loop is welded at. Empty for a standalone full circle or
/// ellipse, which bounds its region without minting a vertex.
fn loop_vertices(loop_edges: &[BoundaryEdge]) -> HashSet<&str> {
    loop_edges
        .iter()
        .flat_map(|be| [be.start_vertex.as_deref(), be.end_vertex.as_deref()])
        .flatten()
        .collect()
}

/// Fold nested loops into the sketch-area model via `subdivide_loops`: every
/// loop stays its own area, carrying the loops immediately nested inside it as
/// holes. A traced face is an area whatever the arrangement did to it, so the
/// only wiring left is the enclosure one: an unsliced washer's ring carries its
/// bore's loop as a hole wire, and the bore is its own area beside it.
///
/// A loop that shares a vertex with the face's own is NOT a hole: the pieces of
/// one arrangement meet at the vertices the trace welded, and the tracer
/// already separated their regions. Two sibling pieces of a sliced washer share
/// the ends of the slice line, so wiring the containment relation in would
/// subtract one from the other (the extrude then built the annulus, not the
/// disc). Only a loop the face surrounds without touching it is a wire.
pub(super) fn nest_surfaces(surfaces: Vec<SurfaceOut>) -> Vec<SurfaceOut> {
    let loops: Vec<Vec<BoundaryEdge>> = surfaces.iter().map(|s| s.boundary.clone()).collect();
    let sub = subdivide_loops(&loops);
    let mut out: Vec<SurfaceOut> = Vec::with_capacity(surfaces.len());
    for (oi, hole_idxs) in sub {
        let mut s = surfaces[oi].clone();
        let own = loop_vertices(&loops[oi]);
        let hole_idxs: Vec<usize> = hole_idxs
            .into_iter()
            .filter(|&i| loop_vertices(&loops[i]).is_disjoint(&own))
            .collect();
        if !hole_idxs.is_empty() {
            s.holes = hole_idxs.into_iter().map(|i| loops[i].clone()).collect();
        }
        out.push(s);
    }
    out
}

pub(super) fn build_edge_queries(hes: &[HalfEdge], he_eid: &[String]) -> Vec<EdgeOut> {
    let mut edges = Vec::new();
    for (edge_idx, i) in (0..hes.len()).step_by(2).enumerate() {
        let (_v0, _v1, eg) = &hes[i];
        let eid = &he_eid[i];
        let edge_type = if matches!(eg, EdgeGeom::Line { .. }) {
            "straightedge"
        } else {
            "edge"
        };
        edges.push(EdgeOut {
            entity_id: eid.clone(),
            edge_index: edge_idx,
            edge_type,
            geom: eg.clone(),
        });
    }
    edges
}

#[cfg(test)]
mod tests {
    use super::*;

    // Deterministic LCG knock-off: enough to shuffle a small fan, no crate
    // dependency, and the same seed gives the same clusters on every machine so
    // a failure is reproducible.
    fn prng(state: &mut u64) -> u64 {
        *state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (*state >> 33) ^ (*state >> 17)
    }

    fn unit(state: &mut u64) -> f64 {
        (prng(state) % 1_000_000) as f64 / 1_000_000.0
    }

    /// One cusp cluster: 3 to 7 departures whose angles all fall inside a
    /// ~2e-7 rad window, with curvatures that disagree with the angle order so
    /// the curvature tie-break actually runs. The old epsilon-window comparator
    /// is intransitive on such a set; the quantised key must produce one
    /// sequence for every input permutation.
    fn cusp_cluster(state: &mut u64) -> Vec<(f64, f64, i64)> {
        let base = unit(state) * 4.0 - 2.0;
        let k = 3 + (prng(state) % 5) as i64;
        (0..k)
            .map(|i| {
                let jitter = (unit(state) - 0.5) * 2.0e-7;
                let curvature = unit(state) * 10.0 - 5.0;
                (base + jitter, curvature, i)
            })
            .collect()
    }

    fn index_order(v: &[(f64, f64, i64)]) -> Vec<i64> {
        let mut c = v.to_vec();
        c.sort_by(departure_order);
        c.iter().map(|k| k.2).collect()
    }

    #[test]
    fn cusp_departure_order_is_a_total_order_under_every_permutation() {
        let mut state: u64 = 0x5eed_5eed;
        for _case in 0..256 {
            let cluster = cusp_cluster(&mut state);
            let expected = index_order(&cluster);
            for _perm in 0..24 {
                let mut shuffled = cluster.clone();
                for i in (1..shuffled.len()).rev() {
                    let j = (prng(&mut state) % (i as u64 + 1)) as usize;
                    shuffled.swap(i, j);
                }
                assert_eq!(
                    index_order(&shuffled),
                    expected,
                    "a permutation changed the departure order of {cluster:?}"
                );
            }
        }
    }

    #[test]
    fn cusp_cluster_orders_by_curvature_inside_the_window() {
        // Two departures the same direction to well under the tie window but
        // with opposite bends: the right-bending edge (negative curvature)
        // must precede the left-bending one regardless of which came first.
        let right = (0.3, -2.0, 7);
        let left = (0.3 + 1e-9, 2.0, 3);
        assert_eq!(index_order(&[right, left]), vec![7, 3]);
        assert_eq!(index_order(&[left, right]), vec![7, 3]);
    }

    #[test]
    fn a_straddled_bucket_edge_orders_by_angle_not_curvature() {
        // -0.55 and +0.45 in ANGLE_TIE units are 1e-7 apart, the full tie
        // window, but they round into adjacent buckets (-1 and 0), so the raw
        // angle decides and curvature never runs. The right-bending edge sits
        // in the later bucket, so a curvature order would reverse this pair;
        // pin the angle order accepted by `departure_order`.
        let earlier_left = (-0.55 * ANGLE_TIE, 2.0, 3);
        let later_right = (0.45 * ANGLE_TIE, -2.0, 7);
        assert_eq!(index_order(&[earlier_left, later_right]), vec![3, 7]);
        assert_eq!(index_order(&[later_right, earlier_left]), vec![3, 7]);
    }

    #[test]
    fn a_nan_angle_sorts_before_every_real_angle() {
        // A poisoned param that reached the geometry pass has no direction to
        // order by; `angle_bucket` must park it in the lowest bucket rather
        // than let a raw comparison fall back to Equal (an unordered fan is a
        // lost face).
        assert_eq!(angle_bucket(f64::NAN), i64::MIN);
        let nan = (f64::NAN, 0.0, 5);
        let real = (-10.0, 0.0, 9);
        assert_eq!(index_order(&[nan, real]), vec![5, 9]);
        assert_eq!(index_order(&[real, nan]), vec![5, 9]);
    }
}

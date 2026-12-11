//! Invariant oracle for the sketch area builder: an independent judge of
//! `detect_topology`'s OUTPUT that trusts neither the DCEL pass, nor the trace
//! order, nor the hole nesting. It re-derives the ground truth from the raw
//! input geometry alone (its own curve classification, its own sampling, its
//! own grid) and then asks whether the builder's faces are exactly the regions
//! those curves bound.
//!
//! Four checks:
//!
//! 1. Coverage (the strong one). Polygonize every real input curve at a chord
//!    tolerance tied to the grid, lay a grid over the bbox (a cell is
//!    `scale/200`), mark a cell "on curve" when its rectangle comes within
//!    `3 * TOL_TOPOLOGY_MERGE` of a curve, and flood fill the rest from the
//!    border. A cell the fill does not reach must lie inside exactly one built
//!    face (outer loop minus holes), unless the even/odd hole rule reads its
//!    region as a hole, where it must lie in none; a reached cell must lie
//!    inside none. This judges the result without trusting the builder at all.
//! 2. Structure: every loop closes and is non-self-intersecting, every face
//!    side lands on a registered vertex of its own geometry, every face side
//!    names a real non-construction input entity, every hole loop is the
//!    boundary of exactly one other face, each boundary side (half-edge)
//!    appears in exactly one cycle, each split edge piece is used by at most
//!    two sides.
//! 3. Euler: V - E + F = 1 + C over the split graph, the outer face counted in
//!    F, standalone loops counted as their own component.
//! 4. Determinism, entity-order independence and vertex jitter stability, as
//!    separate entry points the fuzz drives with its own seed.
//!
//! Near-merge gaps are a resolution limit of any grid: an opening narrower
//! than about a cell cannot be crossed by a cell-wide flood fill, yet the
//! builder is right to leave the chain there open. The oracle therefore runs
//! two fills: a pessimistic one whose barrier is dilated by a cell (so it
//! cannot slip through a diagonal), and an optimistic one with an explicit
//! TUNNEL between free cells on the two sides of every opening between a
//! curve end and its nearest barrier point. The decision is the builder's own
//! fusion, not grid resolution: an opening the builder demonstrably fuses
//! into one vertex is a seal (two seeded endpoints within MERGE of each
//! other, or an interior contact inside the intersector's window, see
//! `end_fuses`), so no path may thread it; an opening the builder leaves open
//! gets a tunnel instead, certified only when the cell-to-midpoint polyline
//! clears the sampled barrier and every seal. A cell whose reachability
//! differs between the two fills sits behind such an opening and is skipped
//! rather than judged, so an opening the oracle cannot classify is never
//! turned into a false report. A genuinely enclosed region has no
//! end-to-barrier opening to tunnel through, so it stays reported. Tunnels
//! are attempted for openings of any width (the narrow ones are why they
//! exist; wide ones either already pass or are harmless shortcuts), because
//! the grid alignment can hide openings several cells wide at the corner of a
//! contour.
//!
//! Only the JSON entry the `fuzz` build exposes is reachable without
//! `cfg(test)`; the generator-facing helpers below are dead in that build.
//! The coverage, structure and geometry machinery lives in the submodules;
//! this file keeps the entry points and the shared vocabulary.
#![cfg_attr(not(test), allow(dead_code))]

use std::collections::{BTreeMap, BTreeSet};

use super::dcel::{detect_topology, Contact, ContactKind, ContactRef, InputEntity, TopologyOut};
use super::profile_loops::Vec2;
use super::TOL_TOPOLOGY_MERGE as MERGE;
use crate::radians;

mod coverage;
mod geometry;
mod holes;
mod structure;

use coverage::{coverage_violations, face_polys, region_polys};
use geometry::{bbox_of, sample_curve};
use structure::{check_loop, euler_violations, half_edge_usage_violations, hole_wiring_violations};

// The fuzz-feature build reaches only the JSON entry, so the helpers the
// tests and the generator drive are re-exported for `cfg(test)` alone.
pub(crate) use coverage::CELLS_PER_DIAGONAL;
#[cfg(test)]
pub(crate) use coverage::FACE_POLY_MAX_PTS;
pub(crate) use geometry::{compare_face_multisets, face_summaries};
#[cfg(test)]
pub(crate) use geometry::{
    edge_polyline, loop_area_centroid, loop_polygon, point_in_polygon, FaceSummary,
};
#[cfg(test)]
pub(crate) use structure::edge_end;

// ─── Violations ───

/// One invariant violation.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Violation {
    pub(crate) class: &'static str,
    pub(crate) reason: String,
}

impl Violation {
    pub(crate) fn new(class: &'static str, reason: String) -> Self {
        Violation { class, reason }
    }

    /// The text the fuzz minimiser and the checked-in cases carry.
    pub(crate) fn render(&self) -> String {
        format!("{}: {}", self.class, self.reason)
    }
}

// ─── Ground-truth curve set ───

/// A real (non-construction) input curve, re-derived from the raw record by
/// the documented discriminating fields. Deliberately independent of the
/// builder's own `TryFrom` classification: a curve the oracle reads here and
/// the builder does not (or vice versa) is exactly the kind of divergence the
/// coverage check exists to catch.
#[derive(Clone, Debug, PartialEq)]
enum Curve {
    Line {
        p0: Vec2,
        p1: Vec2,
    },
    Circle {
        c: Vec2,
        r: f64,
    },
    Arc {
        c: Vec2,
        r: f64,
        a0: f64,
        a1: f64,
    },
    Ellipse {
        c: Vec2,
        a: f64,
        b: f64,
        theta: f64,
    },
    Spline {
        p0: Vec2,
        c1: Vec2,
        c2: Vec2,
        p3: Vec2,
    },
}

/// Classify one raw record, mirroring the input contract's discriminating
/// order (`spline`, `ellipse`, arc by start+radius, line by start, circle by
/// center). `None` for a record missing a field its kind needs: the builder
/// drops those, so they bound no area and the oracle must not expect any.
fn curve_of(e: &InputEntity) -> Option<Curve> {
    if e.kind.as_deref() == Some("spline") {
        let (Some(p0), Some(c1), Some(c2), Some(p3)) = (e.start, e.c1, e.c2, e.end) else {
            return None;
        };
        return Some(Curve::Spline { p0, c1, c2, p3 });
    }
    if e.kind.as_deref() == Some("ellipse") {
        let (Some(c), Some(a), Some(b)) = (e.center, e.a, e.b) else {
            return None;
        };
        return Some(Curve::Ellipse {
            c,
            a,
            b,
            theta: e.theta.unwrap_or(0.0),
        });
    }
    if e.start.is_some() && e.radius.is_some() {
        let (Some(c), Some(r), Some(a0), Some(a1)) =
            (e.center, e.radius, e.angle_start, e.angle_end)
        else {
            return None;
        };
        return Some(Curve::Arc { c, r, a0, a1 });
    }
    if e.start.is_some() {
        let (Some(p0), Some(p1)) = (e.start, e.end) else {
            return None;
        };
        return Some(Curve::Line { p0, p1 });
    }
    if e.center.is_some() {
        let (Some(c), Some(r)) = (e.center, e.radius) else {
            return None;
        };
        return Some(Curve::Circle { c, r });
    }
    None
}

/// The real curves of one input, in input order, with their entity ids.
fn real_curves(input: &[(String, InputEntity)]) -> Vec<(String, Curve)> {
    let mut out = Vec::new();
    for (eid, e) in input {
        if e.construction {
            continue;
        }
        // A fit spline is a chain, so the coverage ground truth needs every
        // piece: sampling only the first would judge the face against a curve
        // that stops at the first joint.
        if e.kind.as_deref() == Some("fit_spline") {
            if let Some(points) = &e.points {
                if let Ok(curve) =
                    crate::fit_spline::FitSpline::new(points, e.handle_start, e.handle_end)
                {
                    for i in 0..curve.piece_count() {
                        let c = curve.piece(i);
                        out.push((
                            eid.clone(),
                            Curve::Spline {
                                p0: c[0],
                                c1: c[1],
                                c2: c[2],
                                p3: c[3],
                            },
                        ));
                    }
                    continue;
                }
            }
        }
        if let Some(c) = curve_of(e) {
            out.push((eid.clone(), c));
        }
    }
    out
}

/// A few points that bound a curve, for span measurements: the control points
/// for a spline, the centre/radius box for a circle or arc, a conservative box
/// for an ellipse, the endpoints for a line.
fn hull_points(c: &Curve) -> Vec<Vec2> {
    match *c {
        Curve::Line { p0, p1 } => vec![p0, p1],
        Curve::Circle { c, r } => vec![[c[0] - r, c[1] - r], [c[0] + r, c[1] + r]],
        Curve::Arc { c, r, a0, a1 } => vec![
            [c[0] - r, c[1] - r],
            [c[0] + r, c[1] + r],
            [c[0] + r * radians(a0).cos(), c[1] + r * radians(a0).sin()],
            [c[0] + r * radians(a1).cos(), c[1] + r * radians(a1).sin()],
        ],
        Curve::Ellipse { c, a, b, theta: _ } => {
            let r = a.abs().max(b.abs());
            vec![[c[0] - r, c[1] - r], [c[0] + r, c[1] + r]]
        }
        Curve::Spline { p0, c1, c2, p3 } => vec![p0, c1, c2, p3],
    }
}

/// Chord tolerance for the ground-truth sampling: the plan's "well below the
/// merge tolerance" made scale-adaptive. A fixed 1e-7 would emit hundreds of
/// thousands of segments for the r ~ 1000 motifs the generator reaches; tying
/// the tolerance to a hundredth of a cell keeps the segment counts in the
/// hundreds while staying far below a cell, which is all the grid checks need.
fn chord_tol_for(span: f64) -> f64 {
    (MERGE / 2.0).max(span / CELLS_PER_DIAGONAL / 100.0)
}

/// Judge one builder run against its input. `out` must be the output of
/// `detect_topology(input, &[])`.
pub(crate) fn check_topology(input: &[(String, InputEntity)], out: &TopologyOut) -> Vec<Violation> {
    check_topology_with_contacts(input, &[], out)
}

/// Judge one builder run that carried declared contacts. The oracle rebuilds
/// the same identity rule from the RAW geometry and the contacts (it never
/// reads the builder's merge), so a declared join sews the coverage grid's
/// opening exactly as the builder sews the vertex.
pub(crate) fn check_topology_with_contacts(
    input: &[(String, InputEntity)],
    contacts: &[Contact],
    out: &TopologyOut,
) -> Vec<Violation> {
    if input.is_empty() {
        return vec![];
    }
    let curves = real_curves(input);
    let input_ids: BTreeSet<String> = input.iter().map(|(id, _)| id.clone()).collect();
    let construction_ids: BTreeSet<String> = input
        .iter()
        .filter(|(_, e)| e.construction)
        .map(|(id, _)| id.clone())
        .collect();

    // One span for the whole run: the bbox diagonal of the real curves, so the
    // grid and every sampling tolerance agree. Bounding points only: sampling
    // every curve at a fine tolerance just to measure the span is the one
    // quadratic cost the oracle would otherwise pay per check.
    let mut pts: Vec<Vec2> = Vec::new();
    for (_, c) in &curves {
        pts.extend_from_slice(&hull_points(c));
    }
    let span = bbox_of(&pts)
        .map(|b| (b[2] - b[0]).hypot(b[3] - b[1]))
        .unwrap_or(0.0);
    let chord_tol = chord_tol_for(span);
    let declared = declared_seals(input, contacts, chord_tol);

    let mut violations = Vec::new();

    let faces = face_polys(out, chord_tol);
    let voids = region_polys(&out.void_regions, chord_tol);

    if !curves.is_empty() {
        let shells = holes::chains_of(&curves, chord_tol, &out.edges);
        let authored = holes::authored_chains(&curves, chord_tol);
        let split = holes::split_chains(&out.edges, chord_tol);
        violations.extend(coverage_violations(
            &curves, &faces, &voids, chord_tol, &shells, &authored, &split, &declared,
        ));
    }

    let verts: BTreeMap<String, Vec2> = out.vertices.iter().map(|(k, v)| (k.clone(), *v)).collect();
    for (hi, hole) in out.hole_regions.iter().enumerate() {
        // A hole region is a traced face the even/odd rule refused to fill; it
        // must be as well-formed as any surface (closure, live ids, geometry
        // reaching its vertices), or the subdivision it stands for is broken.
        check_loop(
            &format!("hole region {hi}"),
            &hole.boundary,
            &verts,
            &input_ids,
            &construction_ids,
            chord_tol,
            &declared,
            &mut violations,
        );
    }
    for (vi, void) in out.void_regions.iter().enumerate() {
        // A void is a traced face the material rule refused to fill; it is
        // still a face of the subdivision and must be as well formed.
        check_loop(
            &format!("void region {vi}"),
            &void.boundary,
            &verts,
            &input_ids,
            &construction_ids,
            chord_tol,
            &declared,
            &mut violations,
        );
    }
    for (si, s) in out.surfaces.iter().enumerate() {
        for (hi, hole) in s.holes.iter().enumerate() {
            check_loop(
                &format!("surface {si} hole {hi}"),
                hole,
                &verts,
                &input_ids,
                &construction_ids,
                chord_tol,
                &declared,
                &mut violations,
            );
        }
        check_loop(
            &format!("surface {si}"),
            &s.boundary,
            &verts,
            &input_ids,
            &construction_ids,
            chord_tol,
            &declared,
            &mut violations,
        );
    }
    violations.extend(hole_wiring_violations(out));
    violations.extend(half_edge_usage_violations(out));
    violations.extend(euler_violations(out, &declared));

    violations
}

/// The declared-contact seals: the endpoint pairs (and endpoint-to-locus feet)
/// the builder will weld, rebuilt from the raw records and the contacts alone.
/// The oracle does not read the builder's vertex merge; this is its own reading
/// of the same authored rule, so the grid can treat a declared join as the one
/// vertex the Euler identity and coverage expect.
fn declared_seals(
    input: &[(String, InputEntity)],
    contacts: &[Contact],
    chord_tol: f64,
) -> Vec<(Vec2, Vec2)> {
    if contacts.is_empty() {
        return vec![];
    }
    let curves = real_curves(input);
    let mut pts: Vec<Vec2> = Vec::new();
    for (_, c) in &curves {
        pts.extend_from_slice(&hull_points(c));
    }
    let span = bbox_of(&pts)
        .map(|b| (b[2] - b[0]).hypot(b[3] - b[1]))
        .unwrap_or(0.0);
    // The bbox comes from the oracle's own curve hulls (a fit spline
    // contributes its Bezier control points), not from the authoring records
    // `contact_scale` reads, so the measurement stays local. The scale RULE is
    // shared through `sketch_scale_of`, so the floor and the exact-zero
    // fallback cannot drift from the builder's cap.
    let cap = crate::tolerance::verdict_tol(crate::tolerance::sketch_scale_of(span)).max(MERGE);

    let by_id: BTreeMap<&str, &InputEntity> =
        input.iter().map(|(id, e)| (id.as_str(), e)).collect();
    let endpoint = |r: &ContactRef| -> Option<Vec2> {
        let e = by_id.get(r.entity.as_str())?;
        if e.construction {
            return None;
        }
        let end = match r.point.as_deref() {
            Some("start") => false,
            Some("end") => true,
            _ => return None,
        };
        if e.kind.as_deref() == Some("fit_spline") {
            let points = e.points.as_ref()?;
            let curve =
                crate::fit_spline::FitSpline::new(points, e.handle_start, e.handle_end).ok()?;
            let last = curve.knots()[curve.point_count() - 1];
            return Some(if end {
                curve.eval(last)
            } else {
                curve.eval(curve.knots()[0])
            });
        }
        if e.start.is_some() {
            return if end { e.end } else { e.start };
        }
        None
    };
    let host_foot = |r: &ContactRef, p: Vec2| -> Option<Vec2> {
        if r.point.is_some() {
            return None;
        }
        let e = by_id.get(r.entity.as_str())?;
        if e.construction {
            return None;
        }
        let c = curve_of(e)?;
        let sampled = sample_curve(&c, chord_tol);
        sampled
            .pts
            .iter()
            .map(|q| (*q, (q[0] - p[0]).hypot(q[1] - p[1])))
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(q, _)| q)
    };

    let mut out = Vec::new();
    let near = |a: Vec2, b: Vec2| (a[0] - b[0]).hypot(a[1] - b[1]) <= cap;
    for c in contacts {
        match c.kind {
            ContactKind::Join => {
                if let (Some(a), Some(b)) = (endpoint(&c.a), endpoint(&c.b)) {
                    if near(a, b) {
                        out.push((a, b));
                    }
                }
            }
            ContactKind::On => {
                let pa = endpoint(&c.a);
                let pb = endpoint(&c.b);
                if let (Some(a), Some(q)) = (pa, host_foot(&c.b, pa.unwrap_or([0.0, 0.0]))) {
                    if near(a, q) {
                        out.push((a, q));
                    }
                }
                if let (Some(b), Some(q)) = (pb, host_foot(&c.a, pb.unwrap_or([0.0, 0.0]))) {
                    if near(b, q) {
                        out.push((b, q));
                    }
                }
            }
            ContactKind::Tangent { .. } => {}
        }
    }
    out
}

/// Convenience: run the builder and judge the result.
pub(crate) fn check_input(input: &[(String, InputEntity)]) -> Vec<Violation> {
    check_input_with_contacts(input, &[])
}

/// Run the builder with declared contacts and judge the result.
pub(crate) fn check_input_with_contacts(
    input: &[(String, InputEntity)],
    contacts: &[Contact],
) -> Vec<Violation> {
    let out = detect_topology(input, contacts);
    check_topology_with_contacts(input, contacts, &out)
}

/// Determinism against an already-computed run: the vertex id sequence, the
/// edge identity sequence and every face's exact area, holes and centroid must
/// repeat bit-for-bit. Comparing those beats formatting the whole output (a
/// large sketch's debug string is tens of megabytes) and covers the same
/// classes: a randomized vertex pool or edge order changes the ids/indices,
/// a randomized merge changes the areas.
pub(crate) fn check_determinism_against(
    input: &[(String, InputEntity)],
    out: &TopologyOut,
) -> Vec<Violation> {
    let other = detect_topology(input, &[]);
    let ids_a: Vec<&String> = out.vertices.iter().map(|(k, _)| k).collect();
    let ids_b: Vec<&String> = other.vertices.iter().map(|(k, _)| k).collect();
    let edges_a: Vec<(&String, usize)> = out
        .edges
        .iter()
        .map(|e| (&e.entity_id, e.edge_index))
        .collect();
    let edges_b: Vec<(&String, usize)> = other
        .edges
        .iter()
        .map(|e| (&e.entity_id, e.edge_index))
        .collect();
    if ids_a == ids_b && edges_a == edges_b && face_summaries(out) == face_summaries(&other) {
        vec![]
    } else {
        vec![Violation::new(
            "determinism",
            "two runs of the same input differ".to_string(),
        )]
    }
}

/// Determinism: the same input twice, from scratch.
pub(crate) fn check_determinism(input: &[(String, InputEntity)]) -> Vec<Violation> {
    let out = detect_topology(input, &[]);
    check_determinism_against(input, &out)
}

/// Entity-order independence: the permuted input (out[i] = input[perm[i]]) must
/// produce the same face multiset within `1e-9` relative (ids may differ).
pub(crate) fn check_order_independence(
    input: &[(String, InputEntity)],
    perm: &[usize],
) -> Vec<Violation> {
    if perm.len() != input.len() {
        return vec![Violation::new(
            "order",
            "permutation length mismatch".into(),
        )];
    }
    let permuted: Vec<(String, InputEntity)> = perm.iter().map(|&i| input[i].clone()).collect();
    let base = face_summaries(&detect_topology(input, &[]));
    let other = face_summaries(&detect_topology(&permuted, &[]));
    // A reordering moves nothing; the only noise it can introduce is a merge
    // decision at sub-merge distances, so that is the perturbation the
    // comparison is allowed to explain.
    compare_face_multisets(
        "order",
        "entity permutation",
        &base,
        &other,
        1e-9,
        1e-9,
        MERGE / 100.0,
        MERGE,
    )
}

/// Jitter stability: `jittered` is the same input moved by at most
/// `MERGE / 10` per vertex. Face count and areas must hold within `1e-6`
/// relative.
pub(crate) fn check_stability(
    input: &[(String, InputEntity)],
    jittered: &[(String, InputEntity)],
) -> Vec<Violation> {
    let base = face_summaries(&detect_topology(input, &[]));
    let moved = face_summaries(&detect_topology(jittered, &[]));
    // Two endpoints can move towards each other by 2 * MERGE / 10; that is the
    // largest boundary motion the comparison must be able to explain.
    compare_face_multisets(
        "stability",
        "vertex jitter",
        &base,
        &moved,
        1e-6,
        1e-6,
        2.0 * MERGE / 10.0,
        4.0 * MERGE / 10.0,
    )
}

/// Move every defining point of every entity by the same per-entity delta, so a
/// jittered curve stays internally consistent (an arc's centre and endpoints
/// move together).
pub(crate) fn jitter_input(
    input: &[(String, InputEntity)],
    deltas: &[Vec2],
) -> Vec<(String, InputEntity)> {
    let shift = |p: &mut Option<Vec2>, d: Vec2| {
        if let Some(p) = p {
            p[0] += d[0];
            p[1] += d[1];
        }
    };
    input
        .iter()
        .zip(deltas.iter().cycle())
        .map(|((id, e), d)| {
            let mut j = e.clone();
            shift(&mut j.start, *d);
            shift(&mut j.end, *d);
            shift(&mut j.center, *d);
            shift(&mut j.c1, *d);
            shift(&mut j.c2, *d);
            (id.clone(), j)
        })
        .collect()
}

/// JSON of the violations for the node boundary: `[{class, reason, text}]`.
#[cfg(feature = "fuzz")]
pub(crate) fn violations_json(input: &[u8]) -> Result<Vec<u8>, String> {
    let decoded = super::codec::decode_payload(input).map_err(|e| format!("{e:?}"))?;
    let violations = check_input_with_contacts(&decoded.entities, &decoded.contacts);
    let values: Vec<serde_json::Value> = violations
        .iter()
        .map(|v| {
            serde_json::json!({
                "class": v.class,
                "reason": v.reason,
                "text": v.render(),
            })
        })
        .collect();
    serde_json::to_vec(&values).map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "oracle/tests.rs"]
mod tests;

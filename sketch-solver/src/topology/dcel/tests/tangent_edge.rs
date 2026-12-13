//! A circle tangent to a rectangle edge from the overlapping side (the cusp
//! case): bug-sketch-fill-tangency-cusp. The circle centre sits over the sketch
//! and the disc bulges past the top edge, but it touches the bottom edge
//! exactly at one point and crosses the two sides. The tangent direction there
//! is -x, the `atan2` branch cut: the bottom edge reports +PI and the arc's
//! tangent reports -PI + eps, so before the seam is canonicalised the fan sorts
//! the two cusped edges to opposite ends, `next_he` mis-links the vertex and the
//! bounded corner face is dropped. `tangent_hole.rs` covers the opposite
//! arrangement (a circle touching the square from inside); this is the
//! overlapping one, where the tangency sits inside both drawn loops.
//!
//! The 10 x 10 square plus the r8 circle at (5, 8): tangent to the bottom edge
//! at (5, 0), crossing the left and right edges at y = 1.755, bulging over the
//! top edge without cutting it. V=7, E=10 demands F=5, so four bounded faces
//! plus the outer one. Their areas are the two bottom corner triangles
//! (5.57 / 2 each), the square-and-disc overlap (94.43) and the disc outside
//! the square (106.63).

use super::helpers::*;
use crate::topology::dcel::{detect_topology, InputEntity, SurfaceOut};
use crate::topology::oracle::loop_area_centroid;
use crate::topology::profile_loops::BoundaryEdge;

/// Exact Green's quadrature, not a sampled polygon: the cross-checks compare
/// curved areas to closed forms (`PI * r^2`), and an inscribed polygon
/// under-reports a concave arc by enough to blur the 1e-3 budget.
fn loop_area(edges: &[BoundaryEdge]) -> f64 {
    loop_area_centroid(edges).0.abs()
}

/// A surface's filled area: its boundary minus its holes.
fn net_area(s: &SurfaceOut) -> f64 {
    loop_area(&s.boundary) - s.holes.iter().map(|h| loop_area(h)).sum::<f64>()
}

fn square_with_tangent_circle() -> Vec<(String, InputEntity)> {
    // "ci" must not collide with the square's own "a".."d" ids: the split map
    // is keyed by entity id, so a reused id merges two entities' splits.
    let mut g = square(10.0);
    g.push(("ci".into(), circle([5.0, 8.0], 8.0)));
    g
}

#[test]
fn a_circle_tangent_to_the_bottom_edge_keeps_every_region() {
    let t = detect_topology(&square_with_tangent_circle(), &[]);
    let areas: Vec<f64> = t.surfaces.iter().map(net_area).collect();
    assert_eq!(
        t.surfaces.len(),
        4,
        "the two corners, the overlap and the disc tail; got areas {areas:?}"
    );

    // The two bottom corner triangles are congruent (the chord where the disc
    // leaves each side sits at the same height on both). The overlap is smaller
    // than the square and the disc tail larger, so the band splits the two big
    // areas without needing the entity ids (the tail is bounded by the square's
    // three upper sides as well as the arc).
    let corners: Vec<f64> = areas.iter().copied().filter(|a| *a < 10.0).collect();
    let inside_both: f64 = areas
        .iter()
        .copied()
        .filter(|a| (50.0..=100.0).contains(a))
        .sum();
    let disc_outside: f64 = areas.iter().copied().filter(|a| *a > 100.0).sum();
    assert_eq!(corners.len(), 2, "the two corner triangles: {areas:?}");
    for a in &corners {
        assert!((a - 2.7833).abs() < 1e-3, "corner area {a} is not 2.78");
    }
    assert!(
        (inside_both - 94.4334).abs() < 1e-3,
        "square and disc overlap is 94.43: {inside_both}"
    );
    assert!(
        (disc_outside - 106.6285).abs() < 1e-3,
        "the disc outside the square is 106.63: {disc_outside}"
    );

    // Cross-checks: the two pieces partition the whole disc and, with the
    // corners, the whole square. A wrongly dropped or split face breaks one.
    let disc = std::f64::consts::PI * 8.0 * 8.0;
    assert!(
        (inside_both + disc_outside - disc).abs() < 1e-3,
        "overlap + disc tail = the disc: {} vs {disc}",
        inside_both + disc_outside
    );
    assert!(
        (corners[0] + corners[1] + inside_both - 100.0).abs() < 1e-3,
        "corners + overlap = the square: {} vs 100",
        corners[0] + corners[1] + inside_both
    );
}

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

/// A symmetric triangle with its tip at the origin, sides at +/-`deg`, and a
/// circle tangent to both sides. `mirror` opens the triangle towards -x (the
/// handedness of the reported extrude); `rot_deg` rigidly rotates everything.
fn shallow_tangent_triangle(deg: f64, mirror: bool, rot_deg: f64) -> Vec<(String, InputEntity)> {
    let t = deg.to_radians();
    let half_h = 20.0 * t.tan();
    let r = 8.0 * t.sin();
    let sx = if mirror { -1.0 } else { 1.0 };
    let a = rot_deg.to_radians();
    let (ca, sa) = (a.cos(), a.sin());
    let tf = |p: [f64; 2]| -> [f64; 2] {
        let x = p[0] * sx;
        [x * ca - p[1] * sa, x * sa + p[1] * ca]
    };
    let tip = tf([0.0, 0.0]);
    let p1 = tf([20.0, half_h]);
    let p2 = tf([20.0, -half_h]);
    vec![
        ("top".into(), line(tip, p1)),
        ("back".into(), line(p1, p2)),
        ("bot".into(), line(p2, tip)),
        ("disc".into(), circle(tf([8.0, 0.0]), r)),
    ]
}

/// The three expected areas at half-angle `deg`: the tip pocket between the
/// sides and the left arc, the disc, and the rest of the triangle.
fn shallow_tangent_expected(deg: f64) -> [f64; 3] {
    let t = deg.to_radians();
    let r = 8.0 * t.sin();
    let seg = 0.5 * r * r * (std::f64::consts::PI - 2.0 * t - (2.0 * t).sin());
    let pocket = 64.0 * t.sin() * t.cos().powi(3) - seg;
    let disc = std::f64::consts::PI * r * r;
    let outer = 400.0 * t.tan() - disc - pocket;
    [pocket, disc, outer]
}

fn assert_three_shallow_areas(deg: f64, mirror: bool, rot: f64) {
    let t = detect_topology(&shallow_tangent_triangle(deg, mirror, rot), &[]);
    let mut areas: Vec<f64> = t.surfaces.iter().map(net_area).collect();
    let mut want = shallow_tangent_expected(deg);
    assert_eq!(
        t.surfaces.len(),
        3,
        "angle {deg} mirror {mirror} rot {rot}: expected pocket, disc and outer, got {areas:?}"
    );
    areas.sort_by(f64::total_cmp);
    want.sort_by(f64::total_cmp);
    for (got, expected) in areas.iter().zip(want.iter()) {
        assert!(
            (got - expected).abs() < 1e-3,
            "angle {deg} mirror {mirror} rot {rot}: area {got} is not {expected}; all {areas:?}"
        );
    }
}

#[test]
fn a_circle_touching_two_sides_at_a_shallow_angle_keeps_every_region() {
    // The reported case: the circle at (8, 0) with r = 8 sin 10 is tangent to
    // both sides. A single off-tangent crossing from floating-point noise is
    // an odd number of crossings between a line and a closed circle, which
    // loses the pocket and the disc in the face walk.
    assert_three_shallow_areas(10.0, true, 0.0);
    assert_three_shallow_areas(10.0, false, 17.0);
}

#[test]
fn shallow_tangent_triangle_keeps_three_areas_at_every_angle() {
    for mirror in [false, true] {
        for rot in [0.0, 17.0, 37.0, 123.0, 211.0] {
            for deg in 2..=60 {
                assert_three_shallow_areas(deg as f64, mirror, rot);
            }
        }
    }
}

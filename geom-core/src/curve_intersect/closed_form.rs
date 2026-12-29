//! Closed-form crossings of the line/circle pairs, with the sketch pipeline's
//! near-tangent rules. `intersect_curves` leaves these pairs out on purpose
//! (its `intersect_pair` falls through for them); the area builder's dcel and
//! the trim cut query both call these, so a crossing the trim tool offers is
//! exactly a split the area builder makes.
//!
//! Each returns `(param_a, param_b, point)`: a line parameter in `[0, 1]` and a
//! circle angle from `atan2`, i.e. in `(-pi, pi]`. The dcel anchors its circle
//! split convention at that range; callers wanting `[0, 2pi)` wrap it.

use crate::tolerance::{tangent_collapse_tol, tangent_gap_tol};
use crate::{
    Vec2, TOL_TOPOLOGY_EPS as EPS, TOL_TOPOLOGY_MERGE as MERGE, TOL_TOPOLOGY_SPLIT as SPLIT_EPS,
};

/// Segment-segment crossing. Parameters outside `[-EPS, 1 + EPS]` are off a
/// segment; inside they clamp onto it, so a T-junction lands on the end.
pub fn ll(p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2) -> Option<(f64, f64, Vec2)> {
    let dx1 = p2[0] - p1[0];
    let dy1 = p2[1] - p1[1];
    let dx2 = p4[0] - p3[0];
    let dy2 = p4[1] - p3[1];
    let det = dx1 * dy2 - dy1 * dx2;
    if det.abs() < EPS {
        return None;
    }
    let dx3 = p3[0] - p1[0];
    let dy3 = p3[1] - p1[1];
    let mut t = (dx3 * dy2 - dy3 * dx2) / det;
    let mut u = (dx3 * dy1 - dy3 * dx1) / det;
    if !(-EPS..=1.0 + EPS).contains(&t) || !(-EPS..=1.0 + EPS).contains(&u) {
        return None;
    }
    t = t.clamp(0.0, 1.0);
    u = u.clamp(0.0, 1.0);
    Some((t, u, [p1[0] + t * dx1, p1[1] + t * dy1]))
}

/// Segment-circle crossings as `(t, angle, point)`.
pub fn lc(p1: Vec2, p2: Vec2, cx: f64, cy: f64, r: f64) -> Vec<(f64, f64, Vec2)> {
    let dx = p2[0] - p1[0];
    let dy = p2[1] - p1[1];
    let fx = p1[0] - cx;
    let fy = p1[1] - cy;
    let a = dx * dx + dy * dy;
    if a < EPS {
        return vec![];
    }
    let b = 2.0 * (fx * dx + fy * dy);
    let c = fx * fx + fy * fy - r * r;
    let disc = b * b - 4.0 * a * c;
    // Virtual tangent point, `cc`'s rule in the line's terms (see
    // `tolerance::tangent_gap_tol`): a converged tangent constraint leaves
    // `disc` a hair either side of zero, and the MISS side (`disc < 0`) has no
    // roots to offer, so the contact the region closes on is simply lost
    // (bugreports/bug-report-1788207174415).
    //
    // Only the miss side uses this generous gap budget. A near-graze carries
    // two real roots already; the graze branch below collapses only a pair the
    // builder would fuse into one vertex or split parameter anyway, so a real
    // chord stays two crossings.
    let dist = (r * r - disc / (4.0 * a)).max(0.0).sqrt();
    if disc < 0.0 && (dist - r).abs() <= tangent_gap_tol(r, MERGE) {
        let raw = -b / (2.0 * a);
        // The foot is bounded in WORLD units, not in the line parameter: a line
        // whose endpoint is constrained onto the rim it is tangent to has its
        // tangency AT that endpoint, and the solver residual leaves the foot a
        // sliver either side of it. `EPS` on the parameter (1e-9, ~7e-8 world on
        // a sketch-sized segment) is inside that sliver and would drop the very
        // contact this branch exists to keep; MERGE is the distance at which the
        // foot and the endpoint are already the same vertex. Bailing here is
        // exactly what the pre-collapse code did for a miss, and `disc < 0`
        // guarantees there is no real root being given up with it.
        let overhang = (-raw).max(raw - 1.0).max(0.0) * a.sqrt();
        if overhang > MERGE {
            return vec![];
        }
        let t = raw.clamp(0.0, 1.0);
        let ix = p1[0] + t * dx;
        let iy = p1[1] + t * dy;
        return vec![(t, (iy - cy).atan2(ix - cx), [ix, iy])];
    }
    if disc < 0.0 {
        return vec![];
    }
    let sd = disc.max(0.0).sqrt();
    // Graze side: two real roots closer than the vertex merge (or closer than
    // the split de-duplication passes allow on either carrier) are ONE contact
    // in the area builder, not two crossings. Emitting them separately lets
    // the point merge fuse the pair to a single vertex while the split lists
    // keep one or both parameters, which turns a tangent touch into an odd
    // single crossing and loses the regions on either side. Collapse such a
    // pair to the foot (the chord midpoint) so the point lies on the line's
    // perpendicular and the contact reads as the tangent it is.
    let chord = sd / a.sqrt();
    let t_sep = sd / a;
    let angle_sep = if r.abs() > EPS {
        chord / r.abs()
    } else {
        f64::INFINITY
    };
    let foot_overhang = {
        let raw = -b / (2.0 * a);
        (-raw).max(raw - 1.0).max(0.0) * a.sqrt()
    };
    if (chord <= MERGE || t_sep <= SPLIT_EPS || angle_sep <= SPLIT_EPS) && foot_overhang <= MERGE {
        let t = (-b / (2.0 * a)).clamp(0.0, 1.0);
        let ix = p1[0] + t * dx;
        let iy = p1[1] + t * dy;
        return vec![(t, (iy - cy).atan2(ix - cx), [ix, iy])];
    }
    let mut out = Vec::new();
    for sign in [-1.0, 1.0] {
        let raw = (-b + sign * sd) / (2.0 * a);
        if !(-EPS..=1.0 + EPS).contains(&raw) {
            continue;
        }
        let t = raw.clamp(0.0, 1.0);
        // A long segment can clamp both near roots to the same endpoint while
        // the foot overhang keeps the collapse branch from claiming them; the
        // clamped pair is one endpoint contact, not two.
        if out.iter().any(|(seen, _, _)| *seen == t) {
            continue;
        }
        let ix = p1[0] + t * dx;
        let iy = p1[1] + t * dy;
        out.push((t, (iy - cy).atan2(ix - cx), [ix, iy]));
    }
    out
}

/// Circle-circle crossings as `(angle_a, angle_b, point)`.
pub fn cc(cx1: f64, cy1: f64, r1: f64, cx2: f64, cy2: f64, r2: f64) -> Vec<(f64, f64, Vec2)> {
    let d = (cx2 - cx1).hypot(cy2 - cy1);
    if d < EPS {
        return vec![];
    }
    // Foot on the radical axis: the would-be tangent point, well defined on the
    // miss side too, where it is the midpoint of closest approach.
    let a = (r1 * r1 - r2 * r2 + d * d) / (2.0 * d);
    let mx = cx1 + (a * (cx2 - cx1)) / d;
    let my = cy1 + (a * (cy2 - cy1)) / d;

    // Miss side first. A converged tangency that landed a hair apart (d just
    // beyond r1 + r2, or just inside |r1 - r2|) has no roots, so the contact the
    // region closes on is lost. The gap is exactly the residual r_tangent drives
    // (residuals.rs), so asserting the foot within the pair's gap budget (see
    // `tolerance::tangent_gap_tol`) restores the contact with pure headroom: a
    // miss has no crossing to swallow. This is cc's mirror of lc's miss-side
    // rule.
    if d >= r1 + r2 {
        let gap = d - (r1 + r2);
        if gap <= tangent_gap_tol(r1.min(r2), MERGE) {
            return vec![(
                (my - cy1).atan2(mx - cx1),
                (my - cy2).atan2(mx - cx2),
                [mx, my],
            )];
        }
        return vec![];
    }
    if d <= (r1 - r2).abs() {
        let gap = (r1 - r2).abs() - d;
        if gap <= tangent_gap_tol(r1.min(r2), MERGE) {
            return vec![(
                (my - cy1).atan2(mx - cx1),
                (my - cy2).atan2(mx - cx2),
                [mx, my],
            )];
        }
        return vec![];
    }

    // Graze side (|r1 - r2| < d < r1 + r2): two real roots. Fold them into the
    // foot to stop a phantom sliver arc slicing two near-tangent circles
    // (near_tangent_circles_stay_two_standalone_faces). Threshold stays the
    // shipped h-form of `tolerance::tangent_collapse_tol`: on this side widening
    // would swallow a real, if tiny, lens.
    let h2 = r1 * r1 - a * a;
    if h2 < 0.0 {
        return vec![];
    }
    let h = h2.max(0.0).sqrt();
    // Virtual tangent point: when the two roots are within tolerance of
    // coinciding, define the single contact at the foot [mx, my] (the exact
    // tangent point in the h == 0 limit) instead of emitting two near-duplicate
    // intersections that would slice both curves at a phantom sliver.
    if h <= tangent_collapse_tol(r1.min(r2).max(EPS)) {
        return vec![(
            (my - cy1).atan2(mx - cx1),
            (my - cy2).atan2(mx - cx2),
            [mx, my],
        )];
    }
    let ox = (h * (cy2 - cy1)) / d;
    let oy = (h * (cx2 - cx1)) / d;
    let pts: Vec<Vec2> = vec![[mx + ox, my - oy], [mx - ox, my + oy]];
    pts.into_iter()
        .map(|[sx, sy]| {
            (
                (sy - cy1).atan2(sx - cx1),
                (sy - cy2).atan2(sx - cx2),
                [sx, sy],
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lc_collapses_a_graze_whose_roots_are_within_the_vertex_merge() {
        // A shallow tangent the solver left a hair inside the rim: two real
        // roots only 5e-6 apart are one vertex to the area builder, so they
        // must be one contact at the perpendicular foot, not two crossings.
        let r: f64 = 1.0;
        let half_chord: f64 = 2.5e-6;
        let y = (r * r - half_chord * half_chord).sqrt();
        let hit = lc([-2.0, y], [2.0, y], 0.0, 0.0, r);
        assert_eq!(hit.len(), 1, "one virtual tangent contact: {hit:?}");
        assert!(hit[0].2[0].abs() < 1e-12, "foot x: {:?}", hit[0].2);
        assert!((hit[0].2[1] - y).abs() < 1e-12, "foot y: {:?}", hit[0].2);
    }

    #[test]
    fn lc_keeps_both_roots_above_the_vertex_merge() {
        // The other side of the merge: roots further apart than TOL_TOPOLOGY_MERGE
        // are two real crossings and stay two contacts.
        let r: f64 = 1.0;
        let half_chord: f64 = 1e-5;
        let y = (r * r - half_chord * half_chord).sqrt();
        let hit = lc([-2.0, y], [2.0, y], 0.0, 0.0, r);
        assert_eq!(hit.len(), 2, "two distinct crossings: {hit:?}");
        let sep = (hit[0].2[0] - hit[1].2[0]).hypot(hit[0].2[1] - hit[1].2[1]);
        assert!((sep - 2.0 * half_chord).abs() < 1e-12, "separation {sep}");
    }

    #[test]
    fn lc_collapses_when_the_split_parameter_separation_is_under_threshold() {
        // Chord 1e-4 is above the vertex merge, but on a 2000-long segment the
        // root parameters sit 5e-8 apart, inside the split de-duplication step,
        // so the pair must still collapse to one contact at the foot.
        let r: f64 = 1.0;
        let half_chord: f64 = 5e-5;
        let y = (r * r - half_chord * half_chord).sqrt();
        let hit = lc([-1000.0, y], [1000.0, y], 0.0, 0.0, r);
        assert_eq!(hit.len(), 1, "one tangent contact: {hit:?}");
        assert!(hit[0].2[0].abs() < 1e-12, "foot x: {:?}", hit[0].2);
        assert!((hit[0].2[1] - y).abs() < 1e-9, "foot y: {:?}", hit[0].2);
    }

    #[test]
    fn lc_collapses_when_the_angular_separation_is_under_threshold() {
        // On a huge circle a 5e-5 chord spans only 5e-8 radians, inside the
        // split de-duplication step even though the chord clears the merge.
        let r: f64 = 1000.0;
        let half_chord: f64 = 2.5e-5;
        let y = (r * r - half_chord * half_chord).sqrt();
        let hit = lc([-1.0, y], [1.0, y], 0.0, 0.0, r);
        assert_eq!(hit.len(), 1, "one tangent contact: {hit:?}");
        assert!(hit[0].2[0].abs() < 1e-12, "foot x: {:?}", hit[0].2);
        assert!((hit[0].2[1] - y).abs() < 1e-9, "foot y: {:?}", hit[0].2);
    }

    #[test]
    fn lc_does_not_collapse_when_the_foot_is_past_the_overhang() {
        // The foot lies 2e-5 beyond the segment start, past the merge overhang,
        // so the one real crossing inside the segment stays its own point and
        // is not collapsed onto the endpoint.
        let r: f64 = 1.0;
        let half_chord: f64 = 1e-4;
        let y = (r * r - half_chord * half_chord).sqrt();
        let d = 2e-5;
        let len = 4000.0;
        let hit = lc([d, y], [d + len, y], 0.0, 0.0, r);
        assert_eq!(hit.len(), 1, "one real crossing: {hit:?}");
        assert!(
            (hit[0].2[0] - half_chord).abs() < 1e-9,
            "hit: {:?}",
            hit[0].2
        );
    }

    #[test]
    fn lc_dedups_two_roots_clamped_to_the_same_endpoint() {
        // A long segment can clamp both near roots to the start endpoint while
        // the foot overhang keeps the collapse branch from claiming them. They
        // are one endpoint contact, not two duplicates.
        let r: f64 = 1.0;
        let half_chord: f64 = 8e-6;
        let y = (r * r - half_chord * half_chord).sqrt();
        let d = 1.5e-5;
        let len = 1e5;
        let hit = lc([d, y], [d + len, y], 0.0, 0.0, r);
        assert_eq!(hit.len(), 1, "one clamped endpoint contact: {hit:?}");
        assert_eq!(hit[0].0, 0.0, "clamped to the segment start");
        assert!(
            (hit[0].2[0] - d).abs() < 1e-12,
            "start point: {:?}",
            hit[0].2
        );
    }
}

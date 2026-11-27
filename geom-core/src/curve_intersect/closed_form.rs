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
use crate::{Vec2, TOL_TOPOLOGY_EPS as EPS, TOL_TOPOLOGY_MERGE as MERGE};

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
    // Only the miss side. A near-graze already carries two real roots, and they
    // need no help: closer together than MERGE the vertex merge fuses them, and
    // further apart they are an honest chord. Restricting the rule this way is
    // what makes a generous tolerance safe -- on a miss there is no crossing to
    // swallow, so widening it can only invent a contact where the curves come
    // within `gap` of touching, never erase one the user drew.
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
    let mut out = Vec::new();
    let mut seen: Vec<f64> = Vec::new();
    for sign in [-1.0, 1.0] {
        let raw = (-b + sign * sd) / (2.0 * a);
        if !(-EPS..=1.0 + EPS).contains(&raw) {
            continue;
        }
        let t = raw.clamp(0.0, 1.0);
        let key = (t * 1e7).round() / 1e7;
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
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

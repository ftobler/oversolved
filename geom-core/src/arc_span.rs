//! Arc sweep membership: which angles lie on an authored arc, and the
//! normalization that makes an arc parameter increase from its start.
//!
//! The sketch area builder (`sketch-solver` dcel) and the trim cut query
//! (`sketch_cuts`) both ask "is this crossing on the arc", and they must agree:
//! a cut the trim tool offers has to be a piece boundary the area builder
//! would draw. So the one implementation lives here and both crates call it.
//!
//! Arc angles are the document's convention: degrees, CCW from `angle_start`
//! to `angle_end`. Hit angles are radians, as the intersectors return them.

use crate::TOL_TOPOLOGY_SPLIT as SPLIT_EPS;
use crate::{pymod, radians, TOL_TOPOLOGY_EPS as EPS, TOL_TOPOLOGY_MERGE as MERGE, TWO_PI};

/// True when an arc's stored angles coincide modulo a turn, which the builder
/// reads as the whole circle (every angle is on it). Shared by `angle_in_arc`
/// and the split-span check so the two never disagree about which arcs have no
/// endpoints to clip at.
pub fn arc_is_full_turn(start_deg: f64, end_deg: f64) -> bool {
    let s = pymod(radians(start_deg), TWO_PI);
    let e = pymod(radians(end_deg), TWO_PI);
    (s - e).abs() < EPS || (s - e).abs() > TWO_PI - EPS
}

/// The endpoint slack both span checks grant, in radians: the angular width
/// of a MERGE-world chord at this radius, floored at EPS. A contact inside
/// that window still belongs to the corner.
fn endpoint_slack(r: f64) -> f64 {
    (MERGE / r.max(EPS)).max(EPS)
}

/// True when the angle `a_rad` lies on the arc's CCW sweep, with the endpoint
/// slack of `endpoint_slack`.
pub fn angle_in_arc(a_rad: f64, r: f64, start_deg: f64, end_deg: f64) -> bool {
    if arc_is_full_turn(start_deg, end_deg) {
        return true;
    }
    let s = pymod(radians(start_deg), TWO_PI);
    let e = pymod(radians(end_deg), TWO_PI);
    let a = pymod(a_rad, TWO_PI);
    // The old EPS-radians window was 1e-9 * r world wide: four orders tighter
    // than the 1e-5 world vertex merge, so a tangent line whose contact landed
    // a hair past an arc endpoint (the ordinary slot corner) was dropped while
    // the same miss against a full circle was fused.
    let slack = endpoint_slack(r);
    if s < e {
        s - slack <= a && a <= e + slack
    } else {
        a >= s - slack || a <= e + slack
    }
}

// Largest |a0| for which the +-TWO_PI step walk stays meaningful. Two floors
// bite as |a0| grows: from ~2^56 rad on, a full turn is below one ulp of a0,
// so `p += TWO_PI` rounds straight back onto p and the loops absorb every
// step even for p == a0; long before that, SPLIT_EPS (1e-7) drops below
// ulp(a0) (~1.2e-7 at 1e9), so the walk's epsilon comparisons stop
// resolving. Real sketch angles (golden corpora live near +-2*pi) sit orders
// of magnitude below.
const WALKABLE_A0: f64 = 1e9;

/// Map a radian parameter into the arc's window
/// `[a0 - SPLIT_EPS, a0 + TWO_PI - SPLIT_EPS)`, so params along one arc
/// increase from its start.
pub fn norm_arc_param(p: f64, a0: f64) -> f64 {
    // The step walks below are the bit-exact code path for anything they can
    // finish: frozen golden payloads depend on that arithmetic. But their
    // iteration count scales with |a0 - p| rather than geometry, and decoded
    // arc angles are untrusted magnitude -- angle_start = 3e38 is finite,
    // passes every solver gate, and would spin ~9e35 single-turn iterations,
    // wedging the Worker permanently (its watchdog is Infinity). Anything the
    // walk cannot finish (or even step through, see WALKABLE_A0) jumps
    // straight to the same landing zone via modulo instead.
    if (p - a0).abs() <= 4.0 * TWO_PI && a0.abs() <= WALKABLE_A0 {
        let mut p = p;
        while p < a0 - SPLIT_EPS {
            p += TWO_PI;
        }
        while p >= a0 + TWO_PI - SPLIT_EPS {
            p -= TWO_PI;
        }
        return p;
    }
    let q = pymod(p - a0, TWO_PI) + a0;
    // Keep the walk's landing interval [a0 - SPLIT_EPS, a0 + TWO_PI - SPLIT_EPS)
    // so split params stay comparable across both paths.
    if q >= a0 + TWO_PI - SPLIT_EPS {
        q - TWO_PI
    } else {
        q
    }
}

/// True when a normalized arc parameter is still on the AUTHORED span.
///
/// A hit that `angle_in_arc` accepted through its endpoint slack can normalize
/// to the far end of `norm_arc_param`'s window: a contact a hair BELOW `a0`
/// (the rounding of a line tangent at an arc's endpoint) lands at
/// `a0 + 2*pi - eps`, the same point but a different split. The half-edge build
/// then emits the span between that split and the authored end, i.e. the
/// complement: a 90 degree corner read as 270 and closed into a full circle
/// (the DB9 report at a non-origin placement). Splitting only where the
/// authored sweep allows keeps the two representations apart.
///
/// `p` is already normalized against `a0 = radians(start_deg)`.
pub fn within_arc_span(radius: f64, start_deg: f64, end_deg: f64, p: f64, a0: f64) -> bool {
    // An arc whose angles coincide modulo a turn is the whole circle to
    // `angle_in_arc`: `norm_arc_param` maps its end back onto `a0`, so the span
    // check would drop every hit it accepted.
    if arc_is_full_turn(start_deg, end_deg) {
        return true;
    }
    let raw = radians(end_deg);
    p <= norm_arc_param(raw, a0) + endpoint_slack(radius)
}

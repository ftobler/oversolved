//! Small vector and rigid-motion helpers the recognizer and the flat mapping
//! share. Kept here instead of a dependency: the crate is the only consumer.

use crate::model::P3;

pub fn add(a: P3, b: P3) -> P3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub fn sub(a: P3, b: P3) -> P3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn scale(a: P3, s: f64) -> P3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

pub fn dot(a: P3, b: P3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn cross(a: P3, b: P3) -> P3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub fn norm(a: P3) -> f64 {
    dot(a, a).sqrt()
}

/// The unit vector, or the zero vector for a degenerate input. A zero result is
/// never a valid direction; callers that require one test for it.
pub fn unit(a: P3) -> P3 {
    let n = norm(a);
    if n <= f64::EPSILON {
        [0.0, 0.0, 0.0]
    } else {
        scale(a, 1.0 / n)
    }
}

/// A unit vector perpendicular to `n`, deterministic for the same `n`.
pub fn perpendicular(n: P3) -> P3 {
    let axis = if n[2].abs() >= 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 0.0, 1.0]
    };
    unit(cross(n, axis))
}

/// The signed angle from `from` to `to` about `axis`, in (-pi, pi]. Both inputs
/// are expected to be perpendicular to the axis.
pub fn signed_angle(from: P3, to: P3, axis: P3) -> f64 {
    let a = unit(from);
    let b = unit(to);
    let s = dot(cross(a, b), axis);
    let c = dot(a, b);
    s.atan2(c)
}

/// A rigid rotation matrix (row major) about the unit `axis` by `angle`.
pub fn rotation_about(axis: P3, angle: f64) -> [f64; 9] {
    let (x, y, z) = (axis[0], axis[1], axis[2]);
    let c = angle.cos();
    let s = angle.sin();
    let t = 1.0 - c;
    [
        t * x * x + c,
        t * x * y - s * z,
        t * x * z + s * y,
        t * x * y + s * z,
        t * y * y + c,
        t * y * z - s * x,
        t * x * z - s * y,
        t * y * z + s * x,
        t * z * z + c,
    ]
}

/// The signed distance from `p` to the plane, positive on the normal side.
pub fn plane_distance(origin: P3, normal: P3, p: P3) -> f64 {
    dot(sub(p, origin), normal)
}

/// The distance between two parallel planes through `a` and `b` with normal
/// `n`, signed along `n`.
pub fn plane_gap(a: P3, b: P3, n: P3) -> f64 {
    dot(sub(b, a), n)
}

/// The component of `p - origin` across the plane normal `n`.
pub fn project_point(p: P3, origin: P3, n: P3) -> P3 {
    let rel = sub(p, origin);
    sub(rel, scale(n, dot(rel, n)))
}

/// The 2D extent of a point set, `[min, max]`.
pub fn bounds_2d(points: &[[f64; 2]]) -> [[f64; 2]; 2] {
    let mut min = [f64::INFINITY, f64::INFINITY];
    let mut max = [f64::NEG_INFINITY, f64::NEG_INFINITY];
    for p in points {
        for i in 0..2 {
            if p[i] < min[i] {
                min[i] = p[i];
            }
            if p[i] > max[i] {
                max[i] = p[i];
            }
        }
    }
    [min, max]
}

//! The K9 tolerance policy: one function for every length and angle check.
//!
//! Native bodies are scaled by the sheet thickness, imported ones additionally
//! take the shape's own largest face and edge tolerance, capped so a sloppy
//! STEP import cannot make a 2.00 sheet accept a 2.03 panel. The constants are
//! mirrored in `frontend/src/kernel/solverConstants.ts` and held equal by the
//! `solverConstants` mirror test.

/// The linear tolerance as a fraction of thickness: `max(TOL_TOPOLOGY_MERGE,
/// TOL_SHEET_LINEAR_FACTOR * t)`.
pub const TOL_SHEET_LINEAR_FACTOR: f64 = 1e-5;
/// Angular tolerance in radians for parallel normals, coaxial axes, tangency
/// and bend angles.
pub const TOL_SHEET_ANGULAR: f64 = 1e-7;
/// The imported linear tolerance is capped at this fraction of thickness.
pub const TOL_SHEET_IMPORTED_CAP_FACTOR: f64 = 0.01;

/// The tolerances one recognition runs with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tolerances {
    pub linear: f64,
    pub angular: f64,
}

impl Tolerances {
    /// The K9 policy. `shape_tol` is the largest BRep_Tool face and edge
    /// tolerance the fact extraction read; it only matters for imports.
    pub fn for_input(t: f64, shape_tol: f64, imported: bool) -> Tolerances {
        let native = geom_core::TOL_TOPOLOGY_MERGE.max(TOL_SHEET_LINEAR_FACTOR * t.abs());
        let linear = if imported {
            let widened = native.max(shape_tol);
            widened
                .min(TOL_SHEET_IMPORTED_CAP_FACTOR * t.abs())
                .max(native)
        } else {
            native
        };
        Tolerances {
            linear,
            angular: TOL_SHEET_ANGULAR,
        }
    }

    /// True when two lengths agree within `linear`.
    pub fn length_eq(&self, a: f64, b: f64) -> bool {
        (a - b).abs() <= self.linear
    }

    /// True when `x` is at most `bound` (a one sided check, still allowing the
    /// tolerance).
    pub fn within(&self, x: f64, bound: f64) -> bool {
        x <= bound + self.linear
    }

    /// True when two unit vectors are parallel (`sign` +1) or antiparallel
    /// (`sign` -1).
    pub fn parallel(&self, a: [f64; 3], b: [f64; 3], sign: f64) -> bool {
        let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        (d - sign).abs() <= self.angular
    }

    /// True when a unit vector is perpendicular to another.
    pub fn perpendicular(&self, a: [f64; 3], b: [f64; 3]) -> bool {
        (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]).abs() <= self.angular
    }
}

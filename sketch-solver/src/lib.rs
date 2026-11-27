//! Sketch constraint solver crate.
//!
//! It comprises the flat typed-array I/O codec, the constraint residual
//! builders, the sketch area topology builder, and the rank / status /
//! per-entity-status / vertex-freedom analysis. The Levenberg-Marquardt driver
//! and the byte cursors it runs on are shared with the mate solver and live in
//! `solver-core`; the assembly mate solver itself is a separate crate
//! (`mate-solver`) compiled to its own wasm binary, so nothing here knows what
//! a mate is.
//!
//! Design invariants the implementation keeps:
//!   - No JS callbacks during a solve; no OCC.js access. The crate does not
//!     know what a brep is.
//!   - Projection is NOT modelled here. A projected entity is just an entity
//!     whose params are pinned (`pinned_mask` / `equality_pins`). Residual
//!     builders branch on geometric kind only (line/circle/arc/point), never on
//!     projected-ness.
//!   - `equality_pins` pin a param to an explicit target that is constraint
//!     payload, not x0 (which is what `pinned_mask` holds a param to).
//!   - `vertex_freedom` (per-entity null-space directions from the Jacobian
//!     SVD) is emitted as the seed for the frontend drag math, which does not
//!     consume it yet (see `solve::vertex_freedom`); the wire field stays so
//!     the layout does not churn.
//!   - `entity_moved` (one bit per entity) says whether the solve moved that
//!     entity by at least half the host's storage quantum. It is the one
//!     tolerance decision the write-back delegates here, and the only reason
//!     `Input::seed_quantum` crosses the wire; the crate still never hard-codes
//!     the document's grid.
//!   - `skip_status_pass` is the drag-mode escape hatch (no per-entity SVD).

pub mod api;
pub mod codec;
pub mod constraints;
/// The interpolating spline through N fit points (the `fit_spline` entity)
/// lives in `geom-core` with the rest of the pure geometry; re-exported here so
/// the solver, the codec and the area builder keep their historical paths.
pub(crate) use geom_core::fit_spline;
pub mod residuals;
/// The JSON boundary of the trim cut query (`geom_core::sketch_cuts`).
pub mod sketch_cuts;
pub mod solve;
#[cfg(test)]
pub mod test_util;
/// The resolution and the threshold ladder it feeds (see the module docs); the
/// two halves of the pipeline that consume it are `solve` and `topology`.
pub(crate) mod tolerance;
pub(crate) mod topology;

#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use constraints::{Axis, Constraint, ConstraintKind, PointSelector, Ref, RefRole};

// The degrees->radians conversion and the ellipse semi-axis floor are shared
// with the pure geometry crate (the curve and loop code uses the very same
// numbers); re-exported so this crate's call sites keep their paths.
pub(crate) use geom_core::{radians, DEG2RAD, MIN_SEMI_AXIS_SQ};

/// Geometric entity kinds the solver understands: seven, the four primitives
/// (line, circle, arc, point) plus ellipse, the cubic Bezier spline, and the
/// interpolating fit spline. Projection is a pin-mask concern, not a kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Line,
    Circle,
    Arc,
    Point,
    Ellipse,
    Spline,
    FitSpline,
}

impl Kind {
    /// Number of scalar params in the flat array for the fixed-size kinds.
    /// `fit_spline` is variable (`2 N + 2 h`), so its count rides the entity
    /// record instead; every call site reads `Entity::param_count`.
    /// Ellipse is `[cx, cy, a, b, theta]` where `a >= b >= 0` are the semi-major
    /// and semi-minor radii and `theta` is the major-axis rotation (degrees, to
    /// match the arc-angle convention; the residuals convert to radians).
    /// Spline is a cubic Bezier `[x1, y1, x2, y2, x3, y3, x4, y4]`: P1/P4 are the
    /// on-curve endpoints, P2/P3 the off-curve control points.
    pub fn fixed_param_count(self) -> Option<usize> {
        Some(match self {
            Kind::Line => 4,
            Kind::Circle => 3,
            Kind::Arc => 5,
            Kind::Point => 2,
            Kind::Ellipse => 5,
            Kind::Spline => 8,
            Kind::FitSpline => return None,
        })
    }

    pub fn from_u8(v: u8) -> Option<Self> {
        Some(match v {
            0 => Kind::Line,
            1 => Kind::Circle,
            2 => Kind::Arc,
            3 => Kind::Point,
            4 => Kind::Ellipse,
            5 => Kind::Spline,
            6 => Kind::FitSpline,
            _ => return None,
        })
    }

    pub fn to_u8(self) -> u8 {
        match self {
            Kind::Line => 0,
            Kind::Circle => 1,
            Kind::Arc => 2,
            Kind::Point => 3,
            Kind::Ellipse => 4,
            Kind::Spline => 5,
            Kind::FitSpline => 6,
        }
    }
}

/// One sketch entity: its kind, the offset into the flat param buffer, the
/// number of params it owns, and the per-kind flag bits (`fit_spline`'s end
/// handles). (The contract's `id_offset` into a separate id buffer is a TS-side
/// concern; the crate works in entity *indices* and never sees string ids.)
#[derive(Debug, Clone)]
pub struct Entity {
    pub kind: Kind,
    pub param_offset: usize,
    /// For a fixed-size kind this must equal `kind.fixed_param_count()`; the
    /// codec rejects a mismatch. `fit_spline` carries its own `2 N + 2 h`.
    pub param_count: usize,
    /// Kind-specific bits: `fit_spline` uses bit 0 for a start handle and bit 1
    /// for an end handle. Zero for every other kind.
    pub flags: u8,
}

impl Entity {
    /// A fixed-size entity with the canonical param count and no flags.
    pub fn new(kind: Kind, param_offset: usize) -> Self {
        Entity {
            kind,
            param_offset,
            param_count: kind.fixed_param_count().unwrap_or(0),
            flags: 0,
        }
    }
}

/// Pin a single param to an explicit target value (constraint payload), as
/// distinct from the `pinned_mask` "does not move from x0" semantics.
#[derive(Debug, Clone, Copy)]
pub struct EqualityPin {
    pub param_index: u32,
    pub target: f64,
}

/// One drag anchor: a contiguous run of params the drag solve holds firm toward
/// its seed with `REG_WEIGHT_DRAG` instead of the gentle base pull. A whole-
/// entity member names the entity's block; a selected point names just its
/// coordinate pair, so the other end of its line keeps the base weight. The host
/// computes these from the layout it already owns, which keeps the crate blind
/// to vertices and to string ids.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DragAnchor {
    pub param_offset: u32,
    pub param_count: u32,
}

/// Solve-time options. `drag_mode` + `skip_status_pass` drive the 60 Hz path.
#[derive(Debug, Clone, Default)]
pub struct Options {
    pub drag_mode: bool,
    /// The params given the firm drag regularization. Empty on a hard solve and
    /// on a malformed drag frame that names no run.
    pub drag_anchors: Vec<DragAnchor>,
    pub skip_status_pass: bool,
}

/// Built from flat typed arrays handed across the WASM boundary (see `codec`).
#[derive(Debug, Clone, Default)]
pub struct Input {
    pub entities: Vec<Entity>,
    pub params_initial: Vec<f64>,
    /// The shape `fixed` and `group` hold, when it is not the solve seed.
    ///
    /// Empty means "the reference is `params_initial`", which is the hard
    /// solve's case: it seeds from the document's stored geometry. A drag seeds
    /// from the previous frame (a vertex drag deforms that seed on purpose), so
    /// the host sends the last hard solve's params here instead and the
    /// constraints keep holding the shape the user authored. A non-empty vector
    /// must have `params_initial`'s length; the codec refuses anything else.
    pub params_reference: Vec<f64>,
    /// One bit per param (LSB-first within each byte); 1 = pinned to its
    /// `params_initial` value.
    pub pinned_mask: Vec<u8>,
    pub equality_pins: Vec<EqualityPin>,
    pub constraints: Vec<Constraint>,
    /// The host's storage grid in document units (zero disables the moved
    /// report). The crate stays blind to where a seed was stored: it only asks
    /// whether the solve moved an entity by more than half of this step, the
    /// smallest difference the grid can represent. See
    /// `tolerance::seed_keep_tol`.
    pub seed_quantum: f64,
    pub options: Options,
}

impl Input {
    /// True when param `i` is pinned to its initial value by `pinned_mask`.
    pub fn is_pinned(&self, i: usize) -> bool {
        let byte = i / 8;
        let bit = i % 8;
        self.pinned_mask
            .get(byte)
            .map(|b| (b >> bit) & 1 == 1)
            .unwrap_or(false)
    }

    /// True when entity `index` exists AND its whole param block lies inside
    /// `params_initial`. Every read of an entity's params is unchecked slicing,
    /// so a stale index (or a `param_offset` from an older param layout) would
    /// panic the Worker; callers use this to drop the reference instead, the way
    /// a constraint with a missing role is dropped.
    pub fn entity_params_in_range(&self, index: usize) -> bool {
        match self.entities.get(index) {
            Some(e) => e
                .param_offset
                .checked_add(e.param_count)
                .is_some_and(|end| end <= self.params_initial.len()),
            None => false,
        }
    }
}

/// Per-entity and overall constraint status.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    FullyConstrained,
    Underconstrained,
    Overconstrained,
}

impl Status {
    pub fn to_u8(self) -> u8 {
        match self {
            Status::FullyConstrained => 0,
            Status::Underconstrained => 1,
            Status::Overconstrained => 2,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct Diagnostics {
    pub residual_norm: f64,
    pub rank: u32,
    pub dof: u32,
    pub iters: u32,
    pub ms: f64,
    /// The realised angular precision of the shipped geometry: the largest
    /// `|row| / seed_len` over the angular rows, in radians. This is OCC's
    /// `Precision::Angular()` read as a target (see `tolerance::OCC_ANGULAR`),
    /// not the verdict: a satisfied sketch may report more than the target, and
    /// the kernel half then knows how far to widen its own merge.
    ///
    /// NaN means "no measured miss for these params", which is broader than an
    /// unsatisfied solve: it is also the drag fast path (no settled solve) and
    /// a GREEN solve whose finished params were restored because the finish
    /// would have flipped the verdict (the shipped geometry is the pre-finish
    /// one). INFINITY is a classification failure (a row or pin the walk could
    /// not class): non-finite so no caller reads it as a satisfied contract.
    pub angular_miss: f64,
    /// The realised positional precision: the largest positional row, in
    /// document length units. The target is `OCC_CONFUSION * 1e-2`, two orders
    /// under the kernel's point identity. NaN and INFINITY mean what
    /// [`Self::angular_miss`] documents.
    pub linear_miss: f64,
}

/// Bit values of `Output::constraint_flags`. One byte per input constraint, in
/// the order `Input::constraints` was sent, so the frontend can map a flag back
/// to the constraint id it authored.
///
/// A redundant constraint is a measurement, not a driver: every row of its
/// Jacobian already lies in the span of the earlier constraints', so removing
/// it changes nothing about the solution set. Blame lands on the LATER
/// constraint, matching "the constraint I just added".
pub const CONSTRAINT_FLAG_REDUNDANT: u8 = 1 << 0;

/// The constraint never reached the residual stack: a stale entity reference,
/// a reference whose params overrun the buffer, or an operand whose kind has no
/// slot the builder reads (a Length on a Point). Such a constraint used to
/// vanish with no trace, so a sketch could report a clean residual while one of
/// its authored constraints did nothing. The flag lets the host name it.
pub const CONSTRAINT_FLAG_DROPPED: u8 = 1 << 1;

/// A satisfied constraint that holds its direction only to second order: its
/// row is stationary at the solved geometry, so the verdict accepts a visible
/// offset while the Jacobian column reads ~0. The classic case is an axis
/// distance naming a point at a circle's or arc's extreme, where the distance
/// is `r * cos(theta)` and the intended solution is the maximum.
///
/// Index is the `Input::constraints` position (the wire index the host maps
/// back to its authored id), not a string: the crate never sees ids.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WeakConstraint {
    pub constraint_index: u32,
    /// How far the sketch can move along that direction, as an ANGLE in
    /// degrees: an arc's or ellipse's angle slot is already in degrees, a
    /// world-length step is read as a rotation over the sketch scale. One unit
    /// keeps the host's "can rotate by up to 0.044 deg" sentence honest whatever
    /// the weak direction is made of. Always finite: a non-finite estimate is
    /// not a measurement and is never emitted.
    pub move_estimate: f64,
}

#[derive(Debug, Clone, Default)]
pub struct Output {
    pub params_solved: Vec<f64>,
    /// Per-entity status code (`Status::to_u8`); empty on the drag fast path and
    /// when `skip_status_pass` is set, since both skip the per-entity SVD.
    pub entity_status: Vec<u8>,
    pub overall_status: u8,
    /// Per-entity null-space directions for drag (Jacobian SVD), flattened as
    /// `[entity_count][dir_x, dir_y, ...]`. Empty on the drag fast path and
    /// when `skip_status_pass` is set.
    pub vertex_freedom: Vec<f64>,
    /// Per-constraint verdict bits (`CONSTRAINT_FLAG_*`), index-aligned with
    /// `Input::constraints`. A dropped constraint is flagged
    /// `CONSTRAINT_FLAG_DROPPED` so the host can report it instead of losing it.
    /// Empty on the drag fast path: the walk is for cold solves, the drag
    /// budget is not.
    pub constraint_flags: Vec<u8>,
    /// Per-constraint miss as a fraction of the sketch scale, index-aligned with
    /// `Input::constraints` and with `constraint_flags` (the wire carries one
    /// count for both). One value per constraint: the largest single-row Newton
    /// step its rows imply (see `solve::constraint_miss`). All zeros on a
    /// satisfied solve; empty on the drag fast path.
    ///
    /// f64, not the f32 a diagnostic could afford: the wire's single scalar
    /// width is an invariant the repo greps for (no f32 on either codec), and
    /// the extra bytes are bounded by the constraint count.
    pub constraint_miss: Vec<f64>,
    /// One bit per entity (LSB-first within each byte, `ceil(n / 8)` bytes): 1
    /// when the solve moved the entity by at least half the host's storage
    /// quantum. Empty on the drag fast path, whose commits go through a
    /// mutation rather than the write-back. See `solve::entity_moved`.
    pub entity_moved: Vec<u8>,
    /// The satisfied constraints that hold their direction only to second order
    /// (see [`WeakConstraint`]). Empty on a clean sketch, on the drag fast path,
    /// and on anything but a fully constrained cold solve: only that verdict can
    /// ship a visible tilt as `dof 0`. Ordered by `move_estimate`, largest
    /// first.
    pub weak_constraints: Vec<WeakConstraint>,
    pub diagnostics: Diagnostics,
}

/// Solve a sketch. See `solve::solve_sketch` for the orchestration.
pub fn solve_sketch(input: &Input) -> Output {
    solve::solve_sketch(input)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn param_counts_match_the_wire_entity_sizes() {
        assert_eq!(Kind::Line.fixed_param_count(), Some(4));
        assert_eq!(Kind::Circle.fixed_param_count(), Some(3));
        assert_eq!(Kind::Arc.fixed_param_count(), Some(5));
        assert_eq!(Kind::Point.fixed_param_count(), Some(2));
        assert_eq!(Kind::Ellipse.fixed_param_count(), Some(5));
        assert_eq!(Kind::Spline.fixed_param_count(), Some(8));
        assert_eq!(Kind::FitSpline.fixed_param_count(), None);
    }

    #[test]
    fn ellipse_kind_code_round_trips() {
        assert_eq!(Kind::from_u8(4), Some(Kind::Ellipse));
        assert_eq!(Kind::Ellipse.to_u8(), 4);
    }

    #[test]
    fn spline_kind_code_round_trips() {
        assert_eq!(Kind::from_u8(5), Some(Kind::Spline));
        assert_eq!(Kind::Spline.to_u8(), 5);
    }

    #[test]
    fn pinned_mask_reads_lsb_first() {
        let input = Input {
            pinned_mask: vec![0b0000_0101],
            ..Default::default()
        };
        assert!(input.is_pinned(0));
        assert!(!input.is_pinned(1));
        assert!(input.is_pinned(2));
        assert!(!input.is_pinned(8)); // out of range -> false
    }

    #[test]
    fn status_codes_match_the_wire() {
        assert_eq!(Status::FullyConstrained.to_u8(), 0);
        assert_eq!(Status::Underconstrained.to_u8(), 1);
        assert_eq!(Status::Overconstrained.to_u8(), 2);
    }

    #[test]
    fn all_kind_codes_round_trip() {
        let kinds = [
            Kind::Line,
            Kind::Circle,
            Kind::Arc,
            Kind::Point,
            Kind::Ellipse,
            Kind::Spline,
            Kind::FitSpline,
        ];
        for (code, kind) in kinds.iter().enumerate() {
            assert_eq!(kind.to_u8() as usize, code);
            assert_eq!(Kind::from_u8(code as u8), Some(*kind));
        }
        // Anything past the defined range is rejected.
        assert_eq!(Kind::from_u8(7), None);
        assert_eq!(Kind::from_u8(u8::MAX), None);
    }
}

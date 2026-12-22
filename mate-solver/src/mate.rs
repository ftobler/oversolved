//! Mate constraint solver types and flat typed-array codec for the WASM boundary.
//!
//! The mate solver reuses `solve_lm` (`solver_core::lm`) with 3D rigid-body residuals:
//! each rigid body carries 7 params (tx, ty, tz, qx, qy, qz, qw - translation +
//! quaternion rotation). Mates constrain the bodies' relative transforms by
//! comparing anchor geometry (point + axis) in world space.
//!
//! ## Input buffer layout
//!
//! ```text
//! header:
//!   u32  magic = MATE_MAGIC ("MTS6")
//!   u32  n_bodies
//!   u32  n_params            // n_bodies * 7
//!   u32  n_mates
//!   u32  n_fixed_bodies      // informational count
//! bodies:         n_bodies x { body_index u32 (informational) }
//! params_initial: n_params x f64
//! fixed_mask:     ceil(n_bodies / 8) bytes (LSB-first, 1 = body is grounded)
//! mates:          n_mates x mate-record (see below)
//! ```
//!
//! ## Mate record (fixed length, 228 bytes)
//!
//! ```text
//!   u8   kind_code
//!   u32  body_a_index
//!   u32  body_b_index
//!   u8   anchor_kind_a       // AnchorKind to_u8
//!   u8   anchor_kind_b
//!   f64  point_a_x, point_a_y, point_a_z  // anchor point in body A local frame
//!   f64  axis_a_x, axis_a_y, axis_a_z     // anchor axis in body A local frame
//!   f64  point_b_x, point_b_y, point_b_z  // anchor point in body B local frame
//!   f64  axis_b_x, axis_b_y, axis_b_z     // anchor axis in body B local frame
//!   u8   flags               // bit 0 = flip, bit 1 = angle_set (Rotating: lock the roll to `angle`),
//!                            // bit 2 = limit_min_set, bit 3 = limit_max_set
//!   f64  offset_x, offset_y, offset_z  // offset vector in body A's LOCAL frame
//!   f64  ratio               // for CopyRotation (gear-like ratio)
//!   f64  radius              // for Tangential (mate-side radius fallback)
//!   f64  angle               // radians, absolute roll target of Fixed/Sliding, and of Rotating when angle_set (TS encodes degrees -> radians)
//!   f64  limit_min           // radians for Rotating, millimetres for Sliding; read only when its flag bit is set
//!   f64  limit_max
//!   f64  perp_a_x, perp_a_y, perp_a_z  // canonical in-plane frame of A's LOCAL axis
//!   f64  perp_b_x, perp_b_y, perp_b_z  // canonical in-plane frame of B's LOCAL axis
//!   f64  weight              // row scale on this mate's residuals/Jacobian (1 for real mates, small for the drag objective)
//! ```
//!
//! There is no per-record version field: the header magic is the version
//! handshake. Any change to this record's shape, field meaning or stride MUST
//! bump `MATE_MAGIC` in the same commit on both sides (this file and
//! app/src/kernel/solveAssembly.ts). The buffer is built and consumed
//! within one solve, but the WASM decoder is fetched from a fixed, unhashed URL
//! and can be a stale cache, so the magic is what makes a width mismatch fail
//! loud instead of being silently dropped. The strides below are additionally
//! pinned against tests/fixtures/mate_wire.txt.
//!
//! ## Output buffer layout
//!
//! ```text
//! header:
//!   u32  magic = MATE_MAGIC_OUT ("MTR6")
//!   u32  n_params
//!   u8   overall_status
//! params_solved: n_params x f64
//! mate_residuals: u32 n_mates, then n_mates x f64 (L2 norm of each mate's
//!                 weighted residual block, in input mate order)
//! limit_flags:    n_mates x u8 (LIMIT_MIN_HIT / LIMIT_MAX_HIT per input mate;
//!                 0 for a mate with no limits or a dropped mate)
//! moved:          n_bodies x u8 (1 when the solve moved that body by more than
//!                 `tolerance::pose_keep_tol` / `POSE_KEEP_ANGLE` from its seed;
//!                 a fixed body is always 0 because it is echoed verbatim)
//! free_dof:       n_bodies x u8 (independent directions each body can still
//!                 move, 0..=6, carried motions included; 0xFF when not
//!                 measured: a live tick, a poisoned, refused, conflicting
//!                 or stalled solve)
//! diagnostics:    f64 residual_norm, u32 rank, u32 dof, u32 iters, f64 ms
//! ```

use crate::codec::{finite, CodecError, Reader, Writer};

// The mate wire format is independent of the sketch format (whose magic is
// plain `MAGIC` in sketch-solver/src/codec.rs): the two crates version their
// buffers separately and never read each other's bytes, so the naming
// asymmetry is deliberate and not a rename target.
pub const MATE_MAGIC: u32 = 0x3653_544D; // "MTS6" in LE
pub const MATE_MAGIC_OUT: u32 = 0x3652_544D; // "MTR6" in LE

/// Output limit report, one byte per input mate: the joint's coordinate sits at
/// (or past) the authored minimum / maximum. A solved pose resting on a stop
/// reads as a hit even though its residual is zero, which is what lets the host
/// name the bound the user can see.
pub const LIMIT_MIN_HIT: u8 = 0b01;
pub const LIMIT_MAX_HIT: u8 = 0b10;

/// All mate kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MateKind {
    Fixed,
    Spherical,
    Parallel,
    Sliding,
    Rotating,
    SlidingRotating,
    Tangential,
    CopyRotation,
    ParallelPlaneDistance,
}

impl MateKind {
    /// Every variant, in wire-code order. `all_mate_kinds_decode` iterates this
    /// instead of a hand-typed `0..=8`, so a variant missing from `from_u8`
    /// fails the round trip rather than falling outside a hardcoded range.
    pub const ALL: [MateKind; 9] = [
        MateKind::Fixed,
        MateKind::Spherical,
        MateKind::Parallel,
        MateKind::Sliding,
        MateKind::Rotating,
        MateKind::SlidingRotating,
        MateKind::Tangential,
        MateKind::CopyRotation,
        MateKind::ParallelPlaneDistance,
    ];

    pub fn from_u8(v: u8) -> Option<Self> {
        Some(match v {
            0 => MateKind::Fixed,
            1 => MateKind::Spherical,
            2 => MateKind::Parallel,
            3 => MateKind::Sliding,
            4 => MateKind::Rotating,
            5 => MateKind::SlidingRotating,
            6 => MateKind::Tangential,
            7 => MateKind::CopyRotation,
            8 => MateKind::ParallelPlaneDistance,
            _ => return None,
        })
    }

    pub fn to_u8(self) -> u8 {
        match self {
            MateKind::Fixed => 0,
            MateKind::Spherical => 1,
            MateKind::Parallel => 2,
            MateKind::Sliding => 3,
            MateKind::Rotating => 4,
            MateKind::SlidingRotating => 5,
            MateKind::Tangential => 6,
            MateKind::CopyRotation => 7,
            MateKind::ParallelPlaneDistance => 8,
        }
    }
}

/// Anchor surface kinds used by the Tangential mate to select the
/// correct signed-distance formula (plane-plane, plane-cylinder,
/// cylinder-cylinder). Only Plane, Cylinder and Cone have dedicated
/// formulas; every pair containing a Sphere, Line, Circle, Point or
/// Torus lands in `tangential_residual`'s point-to-point fallback
/// (see the caveat there: it is geometrically right only for centre
/// anchors and reports no error otherwise), which replaces the
/// TS-side `?? 0` coercion this enum was introduced for.
///
/// `Cone` has no formula of its own: every cone arm reuses the cylinder
/// axis-distance formula with the single `Mate.radius`. A cone's radius varies
/// along its axis, so the solve is exact only where the cone's radius equals
/// that value. Modelling it properly needs a per-side radius (and a wire
/// format bump); until then this is a documented approximation, not an error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnchorKind {
    Plane = 0,
    Cylinder = 1,
    Sphere = 2,
    Cone = 3,
    Line = 4,
    Circle = 5,
    Point = 6,
    Torus = 7,
}

impl AnchorKind {
    pub fn from_u8(v: u8) -> Option<Self> {
        Some(match v {
            0 => AnchorKind::Plane,
            1 => AnchorKind::Cylinder,
            2 => AnchorKind::Sphere,
            3 => AnchorKind::Cone,
            4 => AnchorKind::Line,
            5 => AnchorKind::Circle,
            6 => AnchorKind::Point,
            7 => AnchorKind::Torus,
            _ => return None,
        })
    }

    pub fn to_u8(self) -> u8 {
        self as u8
    }
}

/// Pre-resolved anchor geometry for a mate reference.
/// point and axis are in the body's local coordinate frame. `perp` is the
/// canonical in-plane reference direction of `axis` (the editor's canonicalPerp,
/// utils/mateOrientation.ts), carried on the wire so the roll residual measures
/// against the frame an authored `angle` is measured with.
#[derive(Debug, Clone)]
pub struct MateGeometry {
    pub point: [f64; 3],
    pub axis: [f64; 3],
    pub perp: [f64; 3],
}

/// A mate reference: which body + its anchor geometry in local frame
/// + the anchor's surface kind (used by Tangential formula selection).
#[derive(Debug, Clone)]
pub struct MateRef {
    pub body_index: u32,
    pub geometry: MateGeometry,
    pub anchor_kind: AnchorKind,
}

/// A single mate constraint between two bodies.
#[derive(Debug, Clone)]
pub struct Mate {
    pub kind: MateKind,
    pub a: MateRef,
    pub b: MateRef,
    pub flip: bool,
    /// Offset vector expressed in body A's LOCAL frame, so it rotates with A:
    /// the world offset is `R_a * offset`. Fixed adds it to A's anchor to place
    /// B's anchor at A's anchor PLUS the offset (all three components, as a
    /// full 3D translation). Tangential and ParallelPlaneDistance read it
    /// through `axial_offset` (those residuals are a single signed distance:
    /// a clearance for the first, a plane separation along A's normal for the
    /// second). The pre-vector scalar form is a special case of this one: a
    /// scalar `s` is `s * axis_a` in A's local frame, and
    /// `R_a * (s * axis_a) = s * a_w` is exactly what the residual adds once
    /// the scalar expands to the vector form.
    pub offset: [f64; 3],
    /// Gear-like ratio for CopyRotation: `roll_b = ratio * roll_a`.
    pub ratio: f64,
    /// Mate-side radius for Tangential when the geometry itself does
    /// not carry one (e.g. a tangent point on a plane to a virtual cylinder).
    pub radius: f64,
    /// Absolute roll target in radians, read by `Fixed` and `Sliding` (and by
    /// `Rotating` when `angle_set`). The drive's opt-in capture freezes it from
    /// the on-screen pose when the references are picked; an editor pick writes
    /// the nearest quarter turn (not on a hinge). Either way it is authored data rather
    /// than seed state; `abs_roll_residual` measures it from the wire perps.
    pub angle: f64,
    /// Rotating only: the roll is locked to `angle` (one extra row). Unset, the
    /// roll about the shared axis stays free, so a hinge locked at 0 and a free
    /// hinge differ, which `angle` alone cannot say. Fixed and Sliding always
    /// read `angle` and ignore this.
    pub angle_set: bool,
    /// Optional one-sided joint limits. `Rotating` reads them as a roll range in
    /// radians about the same zero as `angle`; `Sliding` reads them as the axial
    /// separation of B's anchor from A's along A's world axis, in wire units.
    /// The value is ignored unless its `*_set` flag is true, so a document with
    /// no limits carries no row and the joint stays free. Inclusive: inside
    /// `[limit_min, limit_max]` the row is zero.
    pub limit_min: f64,
    pub limit_max: f64,
    pub limit_min_set: bool,
    pub limit_max_set: bool,
    /// Row scale `s` on this mate's residual block and Jacobian rows, so its
    /// least-squares contribution is `s^2 * r^2`. Real mates author 1; the live
    /// drag objective authors a small value so it follows the cursor where the
    /// constraints leave a direction free and yields where they do not.
    pub weight: f64,
}

impl Mate {
    /// The offset's signed length along A's anchor axis.
    ///
    /// Residuals that are a single distance measured along that axis
    /// (Tangential's clearance, ParallelPlaneDistance's plane separation) read
    /// only this component: the perpendicular part of the offset points along
    /// DOF those mates deliberately leave free, so it has nowhere to act. A
    /// rotation preserves dot products, so measuring the local offset against
    /// the local axis is the same as measuring `R_a * offset` against `a_w` --
    /// which is why this stays a pose-independent constant and the Jacobians of
    /// those two kinds are unchanged by the widening.
    ///
    /// A degenerate (zero) axis yields 0 rather than NaN, matching the
    /// fail-safe posture of `normalise_axis` in `mate_residuals.rs`.
    pub fn axial_offset(&self) -> f64 {
        let a = &self.a.geometry.axis;
        let n2 = a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
        if n2 < 1e-20 {
            return 0.0;
        }
        (self.offset[0] * a[0] + self.offset[1] * a[1] + self.offset[2] * a[2]) / n2.sqrt()
    }

    /// `axial_offset` as a vector along A's local axis, for the kinds (Rotating)
    /// whose point coincidence shifts by it. The perpendicular part of the
    /// authored offset is dropped for the reason `axial_offset` gives.
    pub fn axial_offset_vector(&self) -> [f64; 3] {
        let a = &self.a.geometry.axis;
        let n = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
        if n < 1e-10 {
            return [0.0; 3];
        }
        let s = self.axial_offset() / n;
        [a[0] * s, a[1] * s, a[2] * s]
    }
}

/// Description of a rigid body in the parameter vector.
/// Each body occupies 7 consecutive params (tx, ty, tz, qx, qy, qz, qw); the
/// body's block starts at `index * 7`, which every reader derives directly, so
/// the struct carries no offset field of its own.
#[derive(Debug, Clone)]
pub struct RigidBody;

/// Input to the mate solver.
#[derive(Debug, Clone)]
pub struct MateInput {
    pub bodies: Vec<RigidBody>,
    /// Flat f64 params: n_bodies * 7 entries (tx, ty, tz, qx, qy, qz, qw).
    pub params_initial: Vec<f64>,
    /// Bitmask: 1 = body is grounded/fixed (its transform is pinned to x0).
    pub fixed_mask: Vec<u8>,
    pub mates: Vec<Mate>,
}

impl MateInput {
    pub fn is_fixed(&self, body_index: usize) -> bool {
        let byte = body_index / 8;
        let bit = body_index % 8;
        self.fixed_mask
            .get(byte)
            .map(|b| (b >> bit) & 1 == 1)
            .unwrap_or(false)
    }
}

/// Mate solver status, mirroring the sketch solver's Status.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MateStatus {
    FullyConstrained,
    Underconstrained,
    Overconstrained,
    /// The residual stayed above tolerance, but a retry from another seed
    /// reached it: the mates are consistent, the first descent just stalled.
    NotConverged,
}

impl MateStatus {
    pub fn to_u8(self) -> u8 {
        match self {
            MateStatus::FullyConstrained => 0,
            MateStatus::Underconstrained => 1,
            MateStatus::Overconstrained => 2,
            MateStatus::NotConverged => 3,
        }
    }
}

/// Diagnostics from the mate solve.
#[derive(Debug, Clone, Default)]
pub struct MateDiagnostics {
    pub residual_norm: f64,
    pub rank: u32,
    pub dof: u32,
    pub iters: u32,
    pub ms: f64,
}

/// Output of the mate solver.
#[derive(Debug, Clone)]
pub struct MateOutput {
    pub params_solved: Vec<f64>,
    pub overall_status: u8,
    /// L2 norm of each solved mate's weighted residual block, in input mate
    /// order. Carried on the wire so the host can mark a mate whose rigid
    /// constraint did not hold without re-deriving the Rust residual formula.
    pub mate_residuals: Vec<f64>,
    /// One byte per INPUT mate in input order: `LIMIT_MIN_HIT` / `LIMIT_MAX_HIT`
    /// when the joint coordinate sits at or past that bound at the reported
    /// pose. A dropped mate keeps a 0 slot so the positional fold stays aligned.
    pub limit_flags: Vec<u8>,
    /// One byte per body: 1 when the solve moved that body by more than
    /// `tolerance::pose_keep_tol(scale)` in translation or `POSE_KEEP_ANGLE` in
    /// rotation. The host's write-back keeps the seed for a 0, so an unchanged
    /// re-solve cannot churn every part's document entry.
    pub moved: Vec<u8>,
    /// One byte per body: how many independent ways the body can still move
    /// at the solved pose (0 grounded or fully held, up to 6), counting the
    /// motions it is carried by. `FREE_DOF_UNKNOWN` when not measured: a live
    /// tick, a poisoned, refused, conflicting or stalled solve.
    pub free_dof: Vec<u8>,
    pub diagnostics: MateDiagnostics,
}

// ─── Codec ───

fn pinned_mask_bytes(n_bodies: usize) -> usize {
    n_bodies.div_ceil(8)
}

/// Read the header: magic, the three body/param/mate counts, the informational
/// fixed-body count, and the informational per-body index entries. Returns the
/// three counts that drive the rest of the decode. The `checked_mul` param-count
/// gate lives here because it is what makes `n_bodies` a count nothing
/// downstream can index off the end of.
fn read_header(r: &mut Reader<'_>) -> Result<(usize, usize, usize), CodecError> {
    if r.u32()? != MATE_MAGIC {
        return Err(CodecError::BadMagic);
    }
    let n_bodies = r.u32()? as usize;
    let n_params = r.u32()? as usize;
    let n_mates = r.u32()? as usize;
    let _n_fixed_bodies = r.u32()?; // informational

    // The layout fixes 7 params per body and every residual reads a body's block
    // as `body_index * 7`, so a header whose two counts disagree describes a
    // buffer nothing downstream can index safely. Reject it here rather than
    // running off the end of `params_initial` mid-solve. `checked_mul` because
    // the counts come off the wire: on wasm32 an unchecked `n_bodies * 7`
    // wraps, and a crafted pair like (613_566_757, 3) wraps back onto a match
    // that would sail through this gate.
    if n_bodies.checked_mul(7) != Some(n_params) {
        return Err(CodecError::ParamCountMismatch);
    }

    // Skip per-body index entries (informational).
    for _ in 0..n_bodies {
        r.u32()?;
    }

    Ok((n_bodies, n_params, n_mates))
}

/// Read one wire f64, gated against non-finite. The mate record's float
/// fields are f64 end to end (see the layout docs).
fn read_f64(r: &mut Reader<'_>) -> Result<f64, CodecError> {
    finite(r.f64()?)
}

/// Read a point/axis/perp/offset triple: three consecutive wire f64s.
fn read_vec3(r: &mut Reader<'_>) -> Result<[f64; 3], CodecError> {
    Ok([read_f64(r)?, read_f64(r)?, read_f64(r)?])
}

/// Read one fixed-length (228-byte) mate record in wire order: kind byte, body
/// indices, anchor kinds, point/axis triplets, flags/flip, offset/ratio/radius/
/// angle, limits, perp triplets, weight.
fn read_mate_record(r: &mut Reader<'_>) -> Result<Mate, CodecError> {
    let kind_byte = r.u8()?;
    let kind = MateKind::from_u8(kind_byte).ok_or(CodecError::BadKind(kind_byte))?;
    let body_a_index = r.u32()?;
    let body_b_index = r.u32()?;

    let ak_a = r.u8()?;
    let anchor_kind_a = AnchorKind::from_u8(ak_a).ok_or(CodecError::BadKind(ak_a))?;
    let ak_b = r.u8()?;
    let anchor_kind_b = AnchorKind::from_u8(ak_b).ok_or(CodecError::BadKind(ak_b))?;

    let point_a = read_vec3(r)?;
    let axis_a = read_vec3(r)?;
    let point_b = read_vec3(r)?;
    let axis_b = read_vec3(r)?;

    let flags = r.u8()?;
    let flip = (flags & 0b0001) != 0;
    let angle_set = (flags & 0b0010) != 0;
    let limit_min_set = (flags & 0b0100) != 0;
    let limit_max_set = (flags & 0b1000) != 0;

    let offset = read_vec3(r)?;
    let ratio = read_f64(r)?;
    let radius = read_f64(r)?;
    let angle = read_f64(r)?;
    let limit_min = read_f64(r)?;
    let limit_max = read_f64(r)?;

    let perp_a = read_vec3(r)?;
    let perp_b = read_vec3(r)?;

    let weight = read_f64(r)?;

    Ok(Mate {
        kind,
        a: MateRef {
            body_index: body_a_index,
            geometry: MateGeometry {
                point: point_a,
                axis: axis_a,
                perp: perp_a,
            },
            anchor_kind: anchor_kind_a,
        },
        b: MateRef {
            body_index: body_b_index,
            geometry: MateGeometry {
                point: point_b,
                axis: axis_b,
                perp: perp_b,
            },
            anchor_kind: anchor_kind_b,
        },
        flip,
        offset,
        ratio,
        radius,
        angle,
        angle_set,
        limit_min,
        limit_max,
        limit_min_set,
        limit_max_set,
        weight,
    })
}

/// Decode a flat `MateInput` buffer.
pub fn decode_mate_input(buf: &[u8]) -> Result<MateInput, CodecError> {
    let mut r = Reader::new(buf);
    let (n_bodies, n_params, n_mates) = read_header(&mut r)?;

    // Header counts are untrusted; see `Reader::capacity_for`. A mate record is
    // a fixed 228 bytes, a param a single f64.
    let mut params_initial = Vec::with_capacity(r.capacity_for(n_params, 8));
    for _ in 0..n_params {
        params_initial.push(finite(r.f64()?)?);
    }

    let mask_len = pinned_mask_bytes(n_bodies);
    let fixed_mask = r.take(mask_len)?.to_vec();

    let mut mates = Vec::with_capacity(r.capacity_for(n_mates, 228));
    for _ in 0..n_mates {
        mates.push(read_mate_record(&mut r)?);
    }

    // `n_bodies` needs no cap of its own: the param-count check above ties it to
    // `n_params`, whose f64s have already been read out of the buffer.
    let bodies = vec![RigidBody; n_bodies];

    Ok(MateInput {
        bodies,
        params_initial,
        fixed_mask,
        mates,
    })
}

/// Encode a MateInput to bytes (test-only - production decode happens on WASM side).
#[cfg(test)]
pub(crate) fn encode_mate_input(input: &MateInput) -> Vec<u8> {
    let mut w = Writer::default();
    w.u32(MATE_MAGIC);
    w.u32(input.bodies.len() as u32);
    w.u32(input.params_initial.len() as u32);
    w.u32(input.mates.len() as u32);
    w.u32(0); // n_fixed_bodies placeholder

    for i in 0..input.bodies.len() as u32 {
        w.u32(i);
    }

    for &p in &input.params_initial {
        w.f64(p);
    }

    let mask_len = pinned_mask_bytes(input.bodies.len());
    for i in 0..mask_len {
        w.u8(input.fixed_mask.get(i).copied().unwrap_or(0));
    }

    for m in &input.mates {
        w.u8(m.kind.to_u8());
        w.u32(m.a.body_index);
        w.u32(m.b.body_index);

        w.u8(m.a.anchor_kind.to_u8());
        w.u8(m.b.anchor_kind.to_u8());

        w.f64(m.a.geometry.point[0]);
        w.f64(m.a.geometry.point[1]);
        w.f64(m.a.geometry.point[2]);
        w.f64(m.a.geometry.axis[0]);
        w.f64(m.a.geometry.axis[1]);
        w.f64(m.a.geometry.axis[2]);

        w.f64(m.b.geometry.point[0]);
        w.f64(m.b.geometry.point[1]);
        w.f64(m.b.geometry.point[2]);
        w.f64(m.b.geometry.axis[0]);
        w.f64(m.b.geometry.axis[1]);
        w.f64(m.b.geometry.axis[2]);

        let mut flags = 0u8;
        if m.flip {
            flags |= 0b0001;
        }
        if m.angle_set {
            flags |= 0b0010;
        }
        if m.limit_min_set {
            flags |= 0b0100;
        }
        if m.limit_max_set {
            flags |= 0b1000;
        }
        w.u8(flags);

        w.f64(m.offset[0]);
        w.f64(m.offset[1]);
        w.f64(m.offset[2]);
        w.f64(m.ratio);
        w.f64(m.radius);
        w.f64(m.angle);
        w.f64(m.limit_min);
        w.f64(m.limit_max);

        w.f64(m.a.geometry.perp[0]);
        w.f64(m.a.geometry.perp[1]);
        w.f64(m.a.geometry.perp[2]);
        w.f64(m.b.geometry.perp[0]);
        w.f64(m.b.geometry.perp[1]);
        w.f64(m.b.geometry.perp[2]);

        w.f64(m.weight);
    }
    w.into_bytes()
}

/// Encode a MateOutput to a flat byte buffer.
pub fn encode_mate_output(out: &MateOutput) -> Vec<u8> {
    let mut w = Writer::default();
    w.u32(MATE_MAGIC_OUT);
    w.u32(out.params_solved.len() as u32);
    w.u8(out.overall_status);
    for &p in &out.params_solved {
        w.f64(p);
    }
    w.u32(out.mate_residuals.len() as u32);
    for &r in &out.mate_residuals {
        w.f64(r);
    }
    debug_assert_eq!(out.limit_flags.len(), out.mate_residuals.len());
    for &f in &out.limit_flags {
        w.u8(f);
    }
    debug_assert_eq!(out.moved.len(), out.params_solved.len() / 7);
    for &m in &out.moved {
        w.u8(m);
    }
    debug_assert_eq!(out.free_dof.len(), out.moved.len());
    for &f in &out.free_dof {
        w.u8(f);
    }
    w.f64(out.diagnostics.residual_norm);
    w.u32(out.diagnostics.rank);
    w.u32(out.diagnostics.dof);
    w.u32(out.diagnostics.iters);
    w.f64(out.diagnostics.ms);
    w.into_bytes()
}

/// Decode a flat MateOutput buffer. Only in-crate tests read the output back
/// through Rust (the host decodes it on the TS side), so it mirrors
/// `encode_mate_input`'s test-only visibility.
#[cfg(test)]
pub(crate) fn decode_mate_output(buf: &[u8]) -> Result<MateOutput, CodecError> {
    let mut r = Reader::new(buf);
    if r.u32()? != MATE_MAGIC_OUT {
        return Err(CodecError::BadMagic);
    }
    let n_params = r.u32()? as usize;
    let overall_status = r.u8()?;
    let mut params_solved = Vec::with_capacity(r.capacity_for(n_params, 8));
    for _ in 0..n_params {
        params_solved.push(r.f64()?);
    }
    let n_mates = r.u32()? as usize;
    let mut mate_residuals = Vec::with_capacity(r.capacity_for(n_mates, 8));
    for _ in 0..n_mates {
        mate_residuals.push(r.f64()?);
    }
    let limit_flags = r.take(n_mates)?.to_vec();
    let moved = r.take(n_params / 7)?.to_vec();
    let free_dof = r.take(n_params / 7)?.to_vec();
    let residual_norm = r.f64()?;
    let rank = r.u32()?;
    let dof = r.u32()?;
    let iters = r.u32()?;
    let ms = r.f64()?;
    Ok(MateOutput {
        params_solved,
        overall_status,
        mate_residuals,
        limit_flags,
        moved,
        free_dof,
        diagnostics: MateDiagnostics {
            residual_norm,
            rank,
            dof,
            iters,
            ms,
        },
    })
}

// ─── Tests ───

#[cfg(test)]
mod tests;

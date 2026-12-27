//! Hand-rolled Levenberg-Marquardt driver accepting an analytic Jacobian from
//! the caller.
//!
//! A classical LM on the normal equations `(JᵀJ + λ·diag(JᵀJ)) δ = -Jᵀr`, in a
//! dense form (LU) for cold solves that also need the final Jacobian, and a
//! sparse form (conjugate gradient) for the drag fast path. Both share a seed
//! anchor that keeps directions the constraints leave free near their seed.

use nalgebra::DMatrix;

use crate::sparse::{self, SparseRow};

mod dense;

// Shared LM tuning. Both drivers use the same cold-solve and drag-fast-path
// constants: a change to one must not silently desynchronize the two paths, so
// they live at module scope instead of in each function.
const MAX_ITERS: u32 = 200;
/// Iteration budget of the dense driver's proximal polish phase. It starts
/// next to a solution, where LM converges in a handful of steps; the cap only
/// bounds an unsatisfiable system that keeps creeping.
const POLISH_ITERS: u32 = 50;
const GTOL: f64 = 1e-10;
const XTOL: f64 = 1e-12;
const FTOL: f64 = 1e-12;
const LAMBDA_UP: f64 = 3.0;
const LAMBDA_DOWN: f64 = 0.4;
/// Per-step lambda-increase retries before the driver gives up on a step.
const MAX_RETRIES: usize = 30;
/// Lambda ceiling; past this the damped system is numerically frozen and no
/// further retry can help, so the driver treats the point as a local minimum.
const LAMBDA_MAX: f64 = 1e12;
/// The least curvature a held column is damped by in the sparse driver, relative
/// to the stiffest one. A distance drawn along an axis starts with no curvature
/// across it, so there is nothing to hold yet and the first step would run off
/// sideways.
const HELD_CURVATURE_FLOOR: f64 = 1e-3;

pub struct LmResult {
    pub x: Vec<f64>,
    /// Jacobian at the returned `x` (m rows = residuals, n cols = params).
    pub jacobian: DMatrix<f64>,
    /// Euclidean norm of the residual vector at `x`. Finite on a normal exit;
    /// a non-finite value is reserved for a non-finite residual input, which
    /// returns the seed unchanged with `iters == 0`.
    pub residual_norm: f64,
    /// True when `jacobian` can be handed to a decomposition. Calculated, not
    /// assumed: a caller's Jacobian closure can return a NaN entry at a finite
    /// residual (a singular derivative, a bad probe), and nalgebra's SVD has no
    /// answer for NaN (it can spin or panic), so decomposing that matrix wedges
    /// the worker. A false flag also covers the non-finite-residual exit,
    /// whose returned matrix is a placeholder.
    pub jacobian_finite: bool,
    pub iters: u32,
    /// Why the last phase that ran stopped. A residual that lands short of a
    /// caller's target reads the same whether the gradient test fired at a
    /// true stationary point or a step/cost test fired on a phase that had
    /// stopped making progress; the two call for different answers, so the
    /// reason travels with the result instead of being inferred.
    pub stop: LmStop,
    /// Index of the phase `stop` describes: 0 is the anchored phase, 1 the
    /// proximal polish. Both are 0 when the driver returned before iterating.
    /// The dense driver always ends on the polish, so a normal solve reports 1.
    pub stop_phase: u8,
}

/// The convergence test (or budget) that ended a phase of the dense driver.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LmStop {
    /// The largest gradient component fell under `GTOL`.
    Gradient,
    /// An accepted step was under `XTOL * |x|`.
    Step,
    /// An accepted step's relative cost drop was under `FTOL`.
    Cost,
    /// No downhill step was found: a local minimum of the phase's cost.
    NoDescent,
    /// The phase's iteration budget ran out.
    Budget,
    /// The anchored phase handed over to the manifold phase: its residual
    /// had collapsed under the anchor's own cost. Never ends a solve.
    Handover,
    /// The gradient went non-finite; the driver stopped rather than step on it.
    GradientNonFinite,
    /// No residual rows or no params: nothing to solve.
    Degenerate,
    /// A non-finite residual: the seed is returned untouched.
    NonFinite,
}

/// Relative step for the central finite-difference Jacobian. `cbrt(eps)` is the
/// usual optimum for a 3-point stencil (truncation vs round-off balance), and
/// `floor` is the smallest absolute step the problem's geometry should take:
/// pass its characteristic length, not 1.0, or a sketch drawn at 0.01 is
/// differenced with a step 6e-4 of its own size.
fn fd_step(xj: f64, floor: f64) -> f64 {
    let floor = if floor > 0.0 { floor } else { 1.0 };
    f64::EPSILON.cbrt() * xj.abs().max(floor)
}

/// Central 3-point finite-difference Jacobian of `f` at `x`, with a unit step
/// floor: the convenience form for unit-scale problems and tests. A caller
/// whose geometry is not on the unit scale passes its own length to
/// [`fd_jacobian_scaled`] instead.
pub fn fd_jacobian(f: &impl Fn(&[f64]) -> Vec<f64>, x: &[f64], m: usize) -> DMatrix<f64> {
    fd_jacobian_scaled(f, x, m, 1.0)
}

/// As [`fd_jacobian`], with the step floored at `scale`.
///
/// Unconditionally compiled (not `#[cfg(test)]`) because the sketch solver's
/// test suite calls it across the crate boundary, where `cfg(test)` does not
/// reach.
pub fn fd_jacobian_scaled(
    f: &impl Fn(&[f64]) -> Vec<f64>,
    x: &[f64],
    m: usize,
    scale: f64,
) -> DMatrix<f64> {
    let n = x.len();
    let mut j = DMatrix::<f64>::zeros(m, n);
    if m == 0 {
        return j;
    }
    let mut xp = x.to_vec();
    for col in 0..n {
        let h = fd_step(x[col], scale);
        xp[col] = x[col] + h;
        let f_plus = f(&xp);
        xp[col] = x[col] - h;
        let f_minus = f(&xp);
        xp[col] = x[col];
        let inv = 1.0 / (2.0 * h);
        for row in 0..m {
            j[(row, col)] = (f_plus[row] - f_minus[row]) * inv;
        }
    }
    j
}

fn norm2(v: &[f64]) -> f64 {
    v.iter().map(|&e| e * e).sum::<f64>().sqrt()
}

/// Defensive per-param damping read. A short `damp_scale` is a caller bug, but
/// release wasm builds compile asserts out and this slice feeds per-param
/// indexing mid-solve, so the missing entries degrade to undamped rather than
/// panicking (or indexing out of bounds) inside the worker.
fn damp_scale_at(damp_scale: &[f64], i: usize) -> f64 {
    damp_scale.get(i).copied().unwrap_or(1.0)
}

/// As `damp_scale_at`, for the anchor weight slice: a missing entry reads 1.0,
/// the fallback the pre-split anchor used, so a short slice leaves that param
/// at the default weight instead of unanchored. A caller that wants a param
/// unanchored passes an explicit 0.0.
fn anchor_scale_at(anchor_scale: &[f64], i: usize) -> f64 {
    anchor_scale.get(i).copied().unwrap_or(1.0)
}

/// Seed-anchor (Tikhonov) pull toward the seed `x0`, the gauge control both LM
/// drivers share. The objective gains `0.5 * Σ anchor_i (x_i - x0_i)²`, so the
/// gradient gains `anchor_i (x_i - x0_i)` and the damped normal-equation
/// diagonal gains `anchor_i`. `anchor` holds one absolute weight per param; a
/// short slice leaves the missing params unanchored (weight 0; a caller that
/// wants the default weight passes 1.0), which is the sparse driver's own
/// contract, not `damp_scale_at`'s 1.0 fallback. The dense driver's inline
/// `mu` anchor is this same term with `anchor_i = mu * anchor_scale_i`.
fn anchor_cost(anchor: &[f64], x0: &[f64], x: &[f64]) -> f64 {
    (0..x.len())
        .map(|i| {
            let w = anchor.get(i).copied().unwrap_or(0.0);
            0.5 * w * (x[i] - x0[i]).powi(2)
        })
        .sum()
}

/// Solve `min_x 0.5 * ||f(x)||²` from the seed `x0`. `jac(x)` returns the
/// Jacobian of `f` at `x` (m rows x n cols); the caller supplies it analytically.
///
/// The plain driver on one matrix. Only tests call it: the sketch solver runs
/// the same arithmetic block by block (`solve_lm_blocks`), the mate solver
/// through the entries below.
pub fn solve_lm(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac: &impl Fn(&[f64]) -> DMatrix<f64>,
) -> LmResult {
    solve_lm_damped(x0, f, jac, &vec![1.0; x0.len()])
}

/// One diagonal block of a system: the residual rows and the params that only
/// meet each other. Both lists are ascending.
#[derive(Debug, Clone, Default)]
pub struct LmBlock {
    pub rows: Vec<usize>,
    pub cols: Vec<usize>,
}

/// An [`LmResult`] with one Jacobian per block of the system.
pub struct LmBlocksResult {
    pub x: Vec<f64>,
    pub jacobians: Vec<DMatrix<f64>>,
    pub residual_norm: f64,
    /// True when every Jacobian can be handed to a decomposition.
    pub jacobian_finite: bool,
    pub iters: u32,
    pub stop: LmStop,
    pub stop_phase: u8,
}

impl From<LmResult> for LmBlocksResult {
    /// A system that is one block.
    fn from(one: LmResult) -> Self {
        LmBlocksResult {
            x: one.x,
            jacobians: vec![one.jacobian],
            residual_norm: one.residual_norm,
            jacobian_finite: one.jacobian_finite,
            iters: one.iters,
            stop: one.stop,
            stop_phase: one.stop_phase,
        }
    }
}

/// As `solve_lm` on a system whose Jacobian is block diagonal: `jac` returns one
/// matrix per entry of `blocks`, and each is factored alone.
///
/// The blocks run in lockstep. They share the damping, the anchor, the accept
/// test, the stop tests and the budget, so the steps are the ones the whole
/// matrix would give and only the cubic work shrinks. Solved one after another
/// they would land elsewhere: where a free direction stops is a matter of when
/// the descent stops, and that is decided by all blocks together.
///
/// A param in no block stays at its seed but counts in the state's size, which
/// the step test is relative to. A row in no block counts in the cost.
/// `curvature_floor` is curvature the caller keeps out of `jac` and still wants
/// the damping and the anchor sized for.
pub fn solve_lm_blocks(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac: &impl Fn(&[f64]) -> Vec<DMatrix<f64>>,
    blocks: &[LmBlock],
    curvature_floor: f64,
) -> LmBlocksResult {
    let setup = dense::Setup {
        damp_scale: &vec![1.0; x0.len()],
        prices: None,
        curvature_floor,
        project: false,
    };
    dense::solve_blocks(x0, f(x0), f, jac, blocks, setup, &mut |_| {})
}

/// As `solve_lm_blocks`, with each column damped by the largest curvature it has
/// shown (see `Ctx::hold_curvature`). It gets through where the plain damping
/// creeps on a fading column, but lands elsewhere on a free direction, so it is
/// for a system the plain descent leaves unsolved.
pub fn solve_lm_blocks_held(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac: &impl Fn(&[f64]) -> Vec<DMatrix<f64>>,
    blocks: &[LmBlock],
) -> LmBlocksResult {
    let ones = vec![1.0; x0.len()];
    let prices = dense::AnchorPrices {
        scale: &ones,
        bodies: Some(&[]),
    };
    let setup = dense::Setup {
        damp_scale: &ones,
        prices: Some(prices),
        curvature_floor: 0.0,
        project: false,
    };
    dense::solve_blocks(x0, f(x0), f, jac, blocks, setup, &mut |_| {})
}

/// The seed anchor of a param that turns a set of points instead of moving one.
///
/// Turning points by `phi` costs the anchor their squared chords, `2 r^2 (1 -
/// cos phi)`, not the squared arc: a quarter turn is already a fifth cheaper
/// than a spring says, and an anchor that prices it as a spring lands
/// elsewhere on the solution set than the points themselves would.
#[derive(Debug, Clone, Copy)]
pub struct Swing {
    /// The param's length per radian.
    pub lever: f64,
    /// The share of the price that is chords; the rest is a plain spring (a
    /// degree-valued slot that gains the turn).
    pub chords: f64,
}

impl Swing {
    /// The price of a displacement, `d^2` near zero.
    fn price(self, d: f64) -> f64 {
        let chord = 2.0 * self.lever * (0.5 * d / self.lever).sin();
        self.chords * chord * chord + (1.0 - self.chords) * d * d
    }

    /// Half the price's derivative.
    fn pull(self, d: f64) -> f64 {
        self.chords * self.lever * (d / self.lever).sin() + (1.0 - self.chords) * d
    }

    /// Half the price's second derivative, floored: past a quarter turn the
    /// chords stop curving upward, and a step needs a positive metric.
    fn stiffness(self, d: f64) -> f64 {
        (self.chords * (d / self.lever).cos() + 1.0 - self.chords).max(0.1)
    }
}

/// As `solve_lm`, for params that stand for many others (a rigid body's shift
/// and turn). `anchor_scale[i]` multiplies the seed anchor's weight on param
/// `i`, so it resists the anchor's choice like the many would; `swings` names
/// the params whose price is a [`Swing`]'s. The damping stays unscaled.
///
/// The free directions land at the anchor's minimiser on the solution set (see
/// `dense::manifold_phase`): a heavy param linked to a light one makes the
/// anchored descent creep, and stopping it on its budget lands anywhere. Each
/// column is damped by the largest curvature it has shown (see
/// `Ctx::hold_curvature`).
pub fn solve_lm_priced(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac: &impl Fn(&[f64]) -> DMatrix<f64>,
    anchor_scale: &[f64],
    swings: &[(usize, Swing)],
) -> LmResult {
    let mut no_retract = |_state: &mut [f64]| {};
    let damp_scale = vec![1.0; x0.len()];
    let prices = dense::AnchorPrices {
        scale: anchor_scale,
        bodies: Some(swings),
    };
    let setup = dense::Setup {
        damp_scale: &damp_scale,
        prices: Some(prices),
        curvature_floor: 0.0,
        project: true,
    };
    dense::solve(x0, f, jac, setup, &mut no_retract)
}

/// As `solve_lm`, but `damp_scale[i]` multiplies the Marquardt damping on param
/// `i` (the `lambda·diag(JᵀJ)` term only). A scale above 1 shrinks that param's
/// step, biasing the descent away from it where the constraints leave a choice;
/// it never enters the residual or the convergence test, so the solution a fully
/// constrained problem reaches is unchanged. `damp_scale` should have one
/// entry per param; shorter slices degrade to undamped per missing entry
/// instead of panicking mid-solve (see `damp_scale_at`). Entries must be
/// finite and `>= 0`: a negative or NaN scale destroys the positive-
/// definiteness the damping and the seed anchor rely on, silently degrading
/// the solve until the lambda ceiling bails. A zero entry removes that param's
/// Marquardt diagonal floor (and its anchor weight), so use a positive scale
/// for any param that must stay regularized.
pub fn solve_lm_damped(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac: &impl Fn(&[f64]) -> DMatrix<f64>,
    damp_scale: &[f64],
) -> LmResult {
    let mut no_retract = |_state: &mut [f64]| {};
    solve_lm_damped_retract(x0, f, jac, damp_scale, &mut no_retract)
}

/// As `solve_lm_damped`, with a retraction hook: `retract(&mut x)` runs after
/// every ACCEPTED step and can rewrite the state while leaving the pose the
/// closures evaluate unchanged -- the mate solver uses it to fold a body's
/// rotation vector back toward its reference once it has strayed far enough
/// that the rotation-vector exponential stops being a well-conditioned chart
/// (see `MateProblem::retract`). Two consequences the caller relies on:
///
///   - `jac` is only ever asked for a Jacobian of a retracted (or initial)
///     state, so a retraction that re-bases the state's redundant coordinates
///     never leaves a stale linearisation behind;
///   - the seed-anchor cost is re-read at the retracted `x`, because the fold
///     may have zeroed coordinates the trial vector's price included. With a
///     retract that changes nothing, that re-read recomputes `cost_new`
///     exactly and the arithmetic stays bit-identical to `solve_lm_damped`.
///
/// The contract on `retract`: it must leave `f(x)` unchanged (the pose is the
/// same), and it should be a no-op on a state that is already folded -- the
/// anchor target is `x0`, so an initial state handed in with non-zero
/// increments would be re-anchored against a target the fold has moved past.
pub fn solve_lm_damped_retract(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac: &impl Fn(&[f64]) -> DMatrix<f64>,
    damp_scale: &[f64],
    retract: &mut dyn FnMut(&mut [f64]),
) -> LmResult {
    // One scale for both prices: this entry predates the split and its caller
    // (the mate verdict retry) asked for the single-scale behaviour, which the
    // dense driver reproduces bit for bit.
    let setup = dense::Setup {
        damp_scale,
        prices: None,
        curvature_floor: 0.0,
        project: false,
    };
    dense::solve(x0, f, jac, setup, retract)
}

/// As `solve_lm_damped_retract`, with a manifold phase between the anchored
/// phase and the polish: the free directions land at the seed anchor's
/// minimiser on the solution set, not wherever the anchored descent happened
/// to leave them. The anchored phase hands over as soon as its residual has
/// collapsed under the anchor's own cost, so a free direction never creeps
/// toward its seed for the rest of the budget. See `dense::manifold_phase`.
///
/// `anchor_scale` prices the seed anchor per param, separately from the
/// Marquardt damping's `damp_scale`. The two differ only in the lever: the
/// Marquardt term multiplies each column's own curvature, which already carries
/// the lever arm squared, so a scale that prices rotation stiffer than
/// translation cancels there. The anchor is absolute, so the same scale changes
/// WHERE on the solution set a free direction lands, and a caller whose
/// rotation moves a long lever passes a rotation entry that carries that lever.
/// `None` means the anchor shares `damp_scale`, which is the pre-split
/// single-scale entry and reproduces it bit for bit (pinned by test).
///
/// The mate solver's entry: a plane contact leaves its spin free, and the
/// anchored descent closing the contact's gap through a long lever spun the
/// part 56 degrees, which the plain driver then froze where it stood.
pub fn solve_lm_anchor_projected(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac: &impl Fn(&[f64]) -> DMatrix<f64>,
    damp_scale: &[f64],
    anchor_scale: Option<&[f64]>,
    retract: &mut dyn FnMut(&mut [f64]),
) -> LmResult {
    let prices = anchor_scale.map(|scale| dense::AnchorPrices {
        scale,
        bodies: None,
    });
    let setup = dense::Setup {
        damp_scale,
        prices,
        curvature_floor: 0.0,
        project: true,
    };
    dense::solve(x0, f, jac, setup, retract)
}

// ─── Sparse LM solver (CG-based) for the drag fast path ───

/// Result of a sparse Levenberg-Marquardt solve. The Jacobian is not returned
/// (the caller already skips status/rank analysis on drag ticks).
pub struct SpLmResult {
    pub x: Vec<f64>,
    /// Euclidean norm of the residual vector at `x`. Finite on a normal exit;
    /// a non-finite value is reserved for a non-finite residual input, which
    /// returns the seed unchanged with `iters == 0`.
    pub residual_norm: f64,
    /// True when the residual and every entry of the last sparse Jacobian were
    /// finite. The drag path reads it to refuse a frame whose Jacobian went
    /// non-finite; the internal CG solve also truncates on an indefinite damped
    /// system, which this flag does not report (that path raises lambda and
    /// retries, and the residual check decides the frame).
    pub jacobian_finite: bool,
    pub iters: u32,
}

/// True when every entry of every sparse row is finite. Sparse rows carry only
/// the nonzeros, so this is the whole matrix.
fn rows_finite(rows: &[SparseRow]) -> bool {
    rows.iter()
        .all(|row| row.iter().all(|&(_, v)| v.is_finite()))
}

/// LM driver that uses a sparse Jacobian + conjugate-gradient linear solve
/// instead of dense JᵀJ + LU. O(nnz·CG_iters·LM_iters) vs O(n³) dense LU.
/// The Jacobian closure returns `Vec<SparseRow>` - one sparse row per residual.
///
/// On the N=100 benchmark this replaces the dominant O(n³) dense factorization
/// with O(nnz) matvecs inside CG, dropping p95 drag latency from ~600 ms toward
/// the 5 ms target.
///
/// Solves unanchored `0.5||r||²`. An under-constrained caller must anchor the
/// null space itself; the drag path uses this unanchored form for its
/// constraint-satisfiability status and `solve_lm_sparse_anchored` for the
/// anchored geometry, instead of a caller-built augmented Jacobian.
pub fn solve_lm_sparse(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac_sparse: &impl Fn(&[f64]) -> Vec<SparseRow>,
) -> SpLmResult {
    solve_lm_sparse_anchored(x0, f, jac_sparse, &[])
}

/// As `solve_lm_sparse`, with a per-param seed anchor: the objective gains
/// `0.5 * Σ anchor_i (x_i - x0_i)²`, the shared gauge-control mechanism the
/// dense driver uses to bound an under-constrained null-space direction. The
/// anchor is absolute (does not vanish as lambda shrinks), so it alone resolves
/// a free DOF whose curvature is zero. `anchor[i]` is the weight on param `i`;
/// a short or empty slice leaves those params unanchored.
///
/// This is an equivalent anchor formulation to adding
/// `sqrt(anchor_i)*(x_i - x0_i)` residual rows, but not bit-identical to it:
/// the driver anchor is an absolute diagonal term (the augmented form would
/// also scale it by lambda), and the initial lambda comes from the unaugmented
/// JᵀJ diagonal. Pass `w²` where a caller previously appended `w*(x-x0)` rows to
/// reproduce the same pull.
///
/// Value contract: every entry must be finite and `>= 0`. A negative or NaN
/// anchor destroys the positive-definiteness the damping and the anchor rely
/// on, silently degrading the solve until the lambda ceiling bails; a zero
/// entry removes that param's anchor. A short slice degrades to unanchored per
/// missing entry instead of panicking mid-solve (mirrors `damp_scale_at`).
pub fn solve_lm_sparse_anchored(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac_sparse: &impl Fn(&[f64]) -> Vec<SparseRow>,
    anchor: &[f64],
) -> SpLmResult {
    sparse_lm(x0, f, jac_sparse, anchor, false, false)
}

/// As `solve_lm_sparse_anchored`, but the anchor follows the iterate: it is
/// re-centred on `x` after every accepted step (a proximal point iteration).
/// It still damps how far each step moves the free directions, yet it never
/// pulls toward a fixed spot, so the result carries none of the seed anchor's
/// `|r| ~ anchor * |x - x0|` bias. Use it to project an anchored compromise
/// back onto the solution set without letting it wander.
pub fn solve_lm_sparse_proximal(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac_sparse: &impl Fn(&[f64]) -> Vec<SparseRow>,
    anchor: &[f64],
) -> SpLmResult {
    sparse_lm(x0, f, jac_sparse, anchor, true, false)
}

/// The sparse solves above, with each column damped by the largest curvature it
/// has shown: `solve_lm_blocks_held` for the drag path. `proximal` picks between
/// the anchored and the proximal form.
pub fn solve_lm_sparse_held(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac_sparse: &impl Fn(&[f64]) -> Vec<SparseRow>,
    anchor: &[f64],
    proximal: bool,
) -> SpLmResult {
    sparse_lm(x0, f, jac_sparse, anchor, proximal, true)
}

fn sparse_lm(
    x0: &[f64],
    f: &impl Fn(&[f64]) -> Vec<f64>,
    jac_sparse: &impl Fn(&[f64]) -> Vec<SparseRow>,
    anchor: &[f64],
    proximal: bool,
    hold_curvature: bool,
) -> SpLmResult {
    let n = x0.len();
    let mut x = x0.to_vec();
    let mut r = f(&x);
    let m = r.len();

    if m == 0 || n == 0 {
        return SpLmResult {
            x,
            residual_norm: norm2(&r),
            jacobian_finite: true,
            iters: 0,
        };
    }

    // Non-finite contract: same refusal as the dense driver, so the drag fast
    // path cannot silently report a bad seed as converged.
    if r.iter().any(|&v| !v.is_finite()) {
        return SpLmResult {
            x,
            residual_norm: norm2(&r),
            jacobian_finite: false,
            iters: 0,
        };
    }

    let mut jac = jac_sparse(&x);
    let mut jacobian_finite = rows_finite(&jac);
    // Where the anchor pulls: the seed, or the iterate itself when proximal.
    let mut target = x0.to_vec();
    let mut cost = 0.5 * r.iter().map(|&e| e * e).sum::<f64>() + anchor_cost(anchor, &target, &x);

    // Initial damping from the scale of JᵀJ's diagonal.
    let mut curvature = sparse::jtj_diag(&jac, n);
    let stiffest = curvature.iter().copied().fold(0.0_f64, f64::max);
    let mut lambda = 1e-3 * stiffest.max(1e-12);
    if hold_curvature {
        for held in &mut curvature {
            *held = held.max(HELD_CURVATURE_FLOOR * stiffest);
        }
    }

    // Reused across retries: `g` is fixed for the whole retry loop, so the
    // negated right-hand side is refilled in place instead of allocated per
    // attempt (5.4).
    let mut neg_g = vec![0.0; n];
    let mut iters = 0;
    while iters < MAX_ITERS {
        iters += 1;

        // Jᵀr, plus the anchor gradient term matching the dense driver's
        // `μ·scale·(x - x0)`.
        let mut g = sparse::gradient(&jac, &r, n);
        for (i, gi) in g.iter_mut().enumerate() {
            *gi += anchor.get(i).copied().unwrap_or(0.0) * (x[i] - target[i]);
        }
        if g.iter().any(|&v| !v.is_finite()) {
            break;
        }
        if g.iter().map(|&v| v.abs()).fold(0.0_f64, f64::max) < GTOL {
            break;
        }

        for (slot, gi) in neg_g.iter_mut().zip(&g) {
            *slot = -gi;
        }

        let mut accepted = false;
        for _ in 0..MAX_RETRIES {
            let (delta, truncated) =
                sparse::damped_solve_scaled(&jac, lambda, &curvature, &neg_g, anchor);
            if truncated {
                // Same posture as the dense path's `LU.solve -> None`: CG met
                // an indefinite direction, so this delta cannot be trusted.
                // Raising lambda pushes the damped system back toward positive
                // definite, so retry instead of accepting an unvetted step.
                lambda *= LAMBDA_UP;
                continue;
            }

            let x_new: Vec<f64> = (0..n).map(|i| x[i] + delta[i]).collect();
            let r_new = f(&x_new);
            let cost_new = 0.5 * r_new.iter().map(|&e| e * e).sum::<f64>()
                + anchor_cost(anchor, &target, &x_new);

            if cost_new < cost {
                let dx = norm2(&delta);
                let cost_drop = cost - cost_new;
                x = x_new;
                r = r_new;
                jac = jac_sparse(&x);
                jacobian_finite = rows_finite(&jac);
                for (held, now) in curvature.iter_mut().zip(sparse::jtj_diag(&jac, n)) {
                    *held = if hold_curvature { held.max(now) } else { now };
                }
                lambda = (lambda * LAMBDA_DOWN).max(1e-12);
                accepted = true;

                let xnorm = norm2(&x).max(1e-30);
                if dx < XTOL * xnorm || cost_drop < FTOL * cost.max(1e-30) {
                    return SpLmResult {
                        x,
                        residual_norm: norm2(&r),
                        jacobian_finite: jacobian_finite && norm2(&r).is_finite(),
                        iters,
                    };
                }
                cost = cost_new;
                if proximal {
                    // The anchor follows the iterate, so its cost drops to 0.
                    target.clone_from(&x);
                    cost = 0.5 * r.iter().map(|&e| e * e).sum::<f64>();
                }
                break;
            }
            lambda *= LAMBDA_UP;
            if lambda > LAMBDA_MAX {
                break;
            }
        }

        if !accepted {
            break;
        }
    }

    SpLmResult {
        x,
        residual_norm: norm2(&r),
        jacobian_finite: jacobian_finite && norm2(&r).is_finite(),
        iters,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The two test fixtures share this shape: a start point, a residual
    // closure and a Jacobian closure. Non-capturing closures coerce to fn
    // pointers, so naming the shape keeps clippy's complexity lint quiet.
    type ResidualFn = fn(&[f64]) -> Vec<f64>;
    type JacobianFn = fn(&[f64]) -> DMatrix<f64>;
    type LmFixture = (Vec<f64>, ResidualFn, JacobianFn);

    fn one_d() -> LmFixture {
        let f = |x: &[f64]| vec![x[0] - 5.0];
        let jac = |_: &[f64]| DMatrix::from_row_slice(1, 1, &[1.0]);
        (vec![0.0], f, jac)
    }

    fn two_d() -> LmFixture {
        let f = |x: &[f64]| vec![x[0] - 3.0, x[1] - 7.0];
        let jac = |_: &[f64]| DMatrix::from_row_slice(2, 2, &[1.0, 0.0, 0.0, 1.0]);
        (vec![1.0, 2.0], f, jac)
    }

    #[test]
    fn solve_lm_converges_1d() {
        let (x0, f, jac) = one_d();
        let r = solve_lm(&x0, &f, &jac);
        assert!((r.x[0] - 5.0).abs() < 1e-6, "x={}", r.x[0]);
        assert!(r.residual_norm < 1e-4, "res={}", r.residual_norm);
    }

    #[test]
    fn solve_lm_converges_2d() {
        let (x0, f, jac) = two_d();
        let r = solve_lm(&x0, &f, &jac);
        assert!((r.x[0] - 3.0).abs() < 1e-6, "x={}", r.x[0]);
        assert!((r.x[1] - 7.0).abs() < 1e-6, "y={}", r.x[1]);
        assert!(r.residual_norm < 1e-4, "res={}", r.residual_norm);
    }

    #[test]
    fn solve_lm_no_residuals_returns_immediately() {
        let f = |_: &[f64]| Vec::<f64>::new();
        let jac = |_: &[f64]| DMatrix::<f64>::zeros(0, 2);
        let r = solve_lm(&[1.0, 2.0], &f, &jac);
        assert_eq!(r.iters, 0);
        assert_eq!(r.x, vec![1.0, 2.0]);
    }

    #[test]
    fn solve_lm_no_params_returns_immediately() {
        let f = |_: &[f64]| vec![1.0, 2.0];
        let jac = |_: &[f64]| DMatrix::<f64>::zeros(2, 0);
        let r = solve_lm(&[], &f, &jac);
        assert_eq!(r.iters, 0);
        assert!(r.residual_norm - (1.0_f64 * 1.0 + 2.0 * 2.0).sqrt() < 1e-12);
    }

    #[test]
    fn solve_lm_damped_with_short_damp_scale_degrades_to_undamped() {
        // An empty scale over a 1-param problem: the missing entry must read
        // as 1.0 and the solve must converge with defined behavior instead of
        // panicking on the index.
        let f = |x: &[f64]| vec![x[0] - 5.0];
        let jac = |_: &[f64]| DMatrix::from_row_slice(1, 1, &[1.0]);
        let r = solve_lm_damped(&[0.0], &f, &jac, &[]);
        assert!((r.x[0] - 5.0).abs() < 1e-6, "x={}", r.x[0]);
        assert!(r.residual_norm < 1e-4, "res={}", r.residual_norm);
    }

    // The retraction hook, which is the whole reason the variant above exists:
    // a caller whose residual closure reads hidden reference state can fold
    // accepted steps into it, so the visible state only ever carries the
    // increment since the last fold. Without the hook the reference would stay
    // pinned at its seed and the correction could only land in the increment;
    // with it, the composition reference + increment is what converges -- and
    // the driver re-reads the anchor cost at the folded point, which is what
    // keeps the stored cost consistent with the state it describes. (The mate
    // solver folds more selectively than this test does; see
    // `MateProblem::retract` for the radius and why.)
    #[test]
    fn solve_lm_damped_retract_folds_accepted_steps_into_the_reference() {
        use std::cell::Cell;
        use std::rc::Rc;
        let reference = Rc::new(Cell::new(0.0));
        let f = {
            let reference = Rc::clone(&reference);
            move |x: &[f64]| vec![reference.get() + x[0] - 5.0]
        };
        let jac = |_: &[f64]| DMatrix::from_row_slice(1, 1, &[1.0]);
        let mut retract = {
            let reference = Rc::clone(&reference);
            move |x: &mut [f64]| {
                reference.set(reference.get() + x[0]);
                x[0] = 0.0;
            }
        };

        let r = solve_lm_damped_retract(&[0.0], &f, &jac, &[1.0], &mut retract);

        assert!((reference.get() + r.x[0] - 5.0).abs() < 1e-6);
        assert_eq!(r.x[0], 0.0, "the increment must read zero after the fold");
        assert!(
            (reference.get() - 5.0).abs() < 1e-6,
            "ref={}",
            reference.get()
        );
        assert!(r.residual_norm < 1e-6, "res={}", r.residual_norm);
    }

    // A retract that changes nothing must leave the arithmetic alone: same
    // converged answer, same residual, as the plain driver.
    #[test]
    fn solve_lm_damped_retract_no_op_matches_solve_lm_damped() {
        let f = |x: &[f64]| vec![x[0] * x[0] - 2.0, x[1] - x[0]];
        let jac = |x: &[f64]| DMatrix::from_row_slice(2, 2, &[2.0 * x[0], 0.0, -1.0, 1.0]);
        let damp = [1.0_f64, 1.0];
        let mut noop = |_state: &mut [f64]| {};
        let plain = solve_lm_damped(&[3.0, 1.0], &f, &jac, &damp);
        let hooked = solve_lm_damped_retract(&[3.0, 1.0], &f, &jac, &damp, &mut noop);
        assert_eq!(plain.x, hooked.x);
        assert_eq!(plain.residual_norm, hooked.residual_norm);
        assert_eq!(plain.iters, hooked.iters);
    }

    #[test]
    fn solve_lm_sparse_converges_1d() {
        let f = |x: &[f64]| vec![x[0] - 5.0];
        let jac = |_: &[f64]| vec![vec![(0, 1.0)]];
        let r = solve_lm_sparse(&[0.0], &f, &jac);
        assert!((r.x[0] - 5.0).abs() < 1e-6, "x={}", r.x[0]);
        assert!(r.residual_norm < 1e-8);
    }

    #[test]
    fn solve_lm_sparse_no_residuals_returns_immediately() {
        let f = |_: &[f64]| Vec::<f64>::new();
        let jac = |_: &[f64]| Vec::<Vec<(usize, f64)>>::new();
        let r = solve_lm_sparse(&[1.0, 2.0], &f, &jac);
        assert_eq!(r.iters, 0);
        assert_eq!(r.x, vec![1.0, 2.0]);
    }

    #[test]
    fn solve_lm_sparse_no_params_returns_immediately() {
        let f = |_: &[f64]| vec![1.0];
        let jac = |_: &[f64]| vec![vec![]];
        let r = solve_lm_sparse(&[], &f, &jac);
        assert_eq!(r.iters, 0);
    }

    #[test]
    fn solve_lm_sparse_terminates_defined_on_a_degenerate_zero_jacobian() {
        // Every Jacobian row empty: the gradient is zero, so LM breaks on the
        // max|g| < GTOL guard before any damped step is attempted, returning
        // the seed with a defined result. This pins that zero-gradient guard
        // (not the CG truncated branch, which the driver's call pattern cannot
        // reach on a zero gradient); truncated-step semantics are covered at
        // the `damped_solve` level in `sparse.rs`.
        let f = |x: &[f64]| vec![x[0] - 5.0];
        let jac = |_: &[f64]| vec![vec![]];
        let r = solve_lm_sparse(&[2.0], &f, &jac);
        assert_eq!(r.x, vec![2.0]);
        assert_eq!(r.iters, 1);
    }

    #[test]
    fn fd_jacobian_matches_analytic_for_a_nonlinear_map() {
        // The cross-check the linear drivers never exercise: central
        // differencing a genuinely nonlinear map (trig and exp) against its
        // hand-written Jacobian. A wrong stencil or step would show as a
        // column-shifted or mis-scaled matrix here.
        let f = |x: &[f64]| vec![x[0].sin() + x[0] * x[1], x[0].exp() - x[1] * x[1]];
        let analytic = |x: &[f64]| {
            DMatrix::from_row_slice(2, 2, &[x[0].cos() + x[1], x[0], x[0].exp(), -2.0 * x[1]])
        };
        let x = [0.37, -1.2];
        let fd = fd_jacobian(&f, &x, 2);
        let want = analytic(&x);
        for r in 0..2 {
            for c in 0..2 {
                let diff = (fd[(r, c)] - want[(r, c)]).abs();
                assert!(
                    diff < 1e-6,
                    "({r},{c}): fd={} analytic={} (diff {diff})",
                    fd[(r, c)],
                    want[(r, c)],
                );
            }
        }
    }

    #[test]
    fn fd_jacobian_handles_more_params_than_residuals() {
        // n > m: an underdetermined map still has a well-defined Jacobian with
        // one column per param, and every column must be differenced.
        let f = |x: &[f64]| vec![x[0] * x[1] + x[2], x[0] * x[0] - x[2]];
        let analytic =
            |x: &[f64]| DMatrix::from_row_slice(2, 3, &[x[1], x[0], 1.0, 2.0 * x[0], 0.0, -1.0]);
        let x = [1.3, -0.7, 2.1];
        let fd = fd_jacobian(&f, &x, 2);
        assert_eq!(fd.nrows(), 2);
        assert_eq!(fd.ncols(), 3);
        let want = analytic(&x);
        for r in 0..2 {
            for c in 0..3 {
                let diff = (fd[(r, c)] - want[(r, c)]).abs();
                assert!(
                    diff < 1e-6,
                    "({r},{c}): fd={} analytic={} (diff {diff})",
                    fd[(r, c)],
                    want[(r, c)],
                );
            }
        }
    }

    #[test]
    fn fd_jacobian_of_zero_residuals_is_empty() {
        let f = |_: &[f64]| Vec::<f64>::new();
        let j = fd_jacobian(&f, &[1.0, 2.0], 0);
        assert_eq!(j.nrows(), 0);
        assert_eq!(j.ncols(), 2);
    }

    // A genuinely nonlinear system the one-step affine fixtures cannot exercise:
    // the unit circle met by the line y = x. Dense driver.
    #[test]
    fn solve_lm_converges_a_nonlinear_circle_line_system() {
        let f = |x: &[f64]| vec![x[0] * x[0] + x[1] * x[1] - 1.0, x[0] - x[1]];
        let jac = |x: &[f64]| DMatrix::from_row_slice(2, 2, &[2.0 * x[0], 2.0 * x[1], 1.0, -1.0]);
        let r = solve_lm(&[1.0, 0.5], &f, &jac);
        let s = 0.5_f64.sqrt();
        assert!((r.x[0] - s).abs() < 1e-6, "x={}", r.x[0]);
        assert!((r.x[1] - s).abs() < 1e-6, "y={}", r.x[1]);
        assert!(r.residual_norm < 1e-8, "res={}", r.residual_norm);
    }

    // The sparse drag path must take real LM retry steps too, not just the
    // affine one-step case. Same nonlinear system, sparse Jacobian rows.
    #[test]
    fn solve_lm_sparse_converges_a_nonlinear_circle_line_system() {
        let f = |x: &[f64]| vec![x[0] * x[0] + x[1] * x[1] - 1.0, x[0] - x[1]];
        let jac = |x: &[f64]| {
            vec![
                vec![(0, 2.0 * x[0]), (1, 2.0 * x[1])],
                vec![(0, 1.0), (1, -1.0)],
            ]
        };
        let r = solve_lm_sparse(&[1.0, 0.5], &f, &jac);
        let s = 0.5_f64.sqrt();
        assert!((r.x[0] - s).abs() < 1e-5, "x={}", r.x[0]);
        assert!((r.x[1] - s).abs() < 1e-5, "y={}", r.x[1]);
        assert!(r.residual_norm < 1e-8, "res={}", r.residual_norm);
    }

    // Underconstrained: one residual over two params leaves x1 free. The seed
    // anchor (dense) and the zero gradient column (sparse) must both keep the
    // free direction at its seed rather than drifting it.
    #[test]
    fn solve_lm_keeps_a_free_param_near_the_seed() {
        let f = |x: &[f64]| vec![x[0] - 1.0];
        let jac = |_: &[f64]| DMatrix::from_row_slice(1, 2, &[1.0, 0.0]);
        let r = solve_lm(&[0.0, 5.0], &f, &jac);
        assert!((r.x[0] - 1.0).abs() < 1e-6, "x0={}", r.x[0]);
        assert!((r.x[1] - 5.0).abs() < 1e-6, "free x1 drifted: {}", r.x[1]);
    }

    #[test]
    fn solve_lm_sparse_keeps_a_free_param_at_the_seed() {
        let f = |x: &[f64]| vec![x[0] - 1.0];
        let jac = |_: &[f64]| vec![vec![(0, 1.0)]];
        let r = solve_lm_sparse(&[0.0, 5.0], &f, &jac);
        assert!((r.x[0] - 1.0).abs() < 1e-6, "x0={}", r.x[0]);
        assert!((r.x[1] - 5.0).abs() < 1e-6, "free x1 drifted: {}", r.x[1]);
    }

    // A coupled free DIRECTION, not just a zero Jacobian column: the residual
    // reads x0 + x1, so the null vector (1, -1) is not orthogonal to the
    // gradient and the unanchored solve drifts x1. The driver anchor must hold
    // it at the seed while x0 takes up the residual. This is the mechanism the
    // drag fast path relies on to stop a free DOF from wandering.
    #[test]
    fn solve_lm_sparse_anchor_holds_a_coupled_free_direction() {
        let f = |x: &[f64]| vec![x[0] + x[1] - 1.0];
        let jac = |_: &[f64]| vec![vec![(0, 1.0), (1, 1.0)]];

        let plain = solve_lm_sparse(&[0.0, 5.0], &f, &jac);
        assert!(
            plain.x[1] < 4.5,
            "unanchored x1 should drift off the seed: {}",
            plain.x[1]
        );

        let anchored = solve_lm_sparse_anchored(&[0.0, 5.0], &f, &jac, &[0.0, 1e-3]);
        assert!(
            (anchored.x[1] - 5.0).abs() < 1e-3,
            "anchored x1 drifted: {}",
            anchored.x[1]
        );
        assert!((anchored.x[0] + anchored.x[1] - 1.0).abs() < 1e-6);
    }

    // The seed anchor must only choose among solutions, never bias the one it
    // lands on. A stiff row far from the seed is where the bias showed: the
    // anchored minimum sits at |r| ~ mu * |x - x0| ~ 1e-5 here, and the
    // proximal polish phase has to remove it.
    #[test]
    fn solve_lm_anchor_leaves_no_residual_bias_far_from_the_seed() {
        let f = |x: &[f64]| vec![100.0 * (x[0] - 50.0)];
        let jac = |_: &[f64]| DMatrix::from_row_slice(1, 2, &[100.0, 0.0]);
        let r = solve_lm(&[0.0, 7.0], &f, &jac);
        assert!(
            r.residual_norm < 1e-9,
            "anchor bias left: {}",
            r.residual_norm
        );
        assert!((r.x[1] - 7.0).abs() < 1e-9, "free x1 drifted: {}", r.x[1]);
    }

    // Non-finite residuals short-circuit to the seed with a non-finite norm,
    // rather than looping on NaN comparisons and reporting convergence.
    #[test]
    fn solve_lm_refuses_a_non_finite_residual() {
        let f = |_: &[f64]| vec![f64::NAN];
        let jac = |_: &[f64]| DMatrix::from_row_slice(1, 1, &[1.0]);
        let r = solve_lm(&[3.0], &f, &jac);
        assert_eq!(r.iters, 0);
        assert_eq!(r.x, vec![3.0]);
        assert!(!r.residual_norm.is_finite());
    }

    #[test]
    fn solve_lm_sparse_refuses_a_non_finite_residual() {
        let f = |_: &[f64]| vec![f64::INFINITY];
        let jac = |_: &[f64]| vec![vec![(0, 1.0)]];
        let r = solve_lm_sparse(&[3.0], &f, &jac);
        assert_eq!(r.iters, 0);
        assert_eq!(r.x, vec![3.0]);
        assert!(!r.residual_norm.is_finite());
    }

    // A finite residual with a NaN Jacobian entry: the driver must report the
    // matrix as undecomposable. Both solver crates gate their SVD on this flag
    // because the SVD has no answer for NaN and would wedge the worker.
    #[test]
    fn solve_lm_reports_a_non_finite_jacobian() {
        let f = |x: &[f64]| vec![x[0] - 5.0];
        let jac = |_: &[f64]| DMatrix::from_row_slice(1, 1, &[f64::NAN]);
        let r = solve_lm(&[0.0], &f, &jac);
        assert!(!r.jacobian_finite, "a NaN Jacobian read as finite");
        assert!(r.residual_norm.is_finite(), "the residual itself was fine");
    }

    #[test]
    fn solve_lm_sparse_reports_a_non_finite_jacobian() {
        let f = |x: &[f64]| vec![x[0] - 5.0];
        let jac = |_: &[f64]| vec![vec![(0, f64::INFINITY)]];
        let r = solve_lm_sparse(&[0.0], &f, &jac);
        assert!(!r.jacobian_finite);
    }

    #[test]
    fn solve_lm_reports_the_test_that_stopped_each_phase() {
        // A linear problem reaches the gradient test at the exact answer.
        // Both phases run, so the reported phase is the polish.
        let (x0, f, jac) = one_d();
        let r = solve_lm(&x0, &f, &jac);
        assert_eq!(r.stop_phase, 1);
        assert_eq!(r.stop, LmStop::Gradient);
        // A search that runs out of budget is the one reason the next phase
        // starts, so a caller can tell "converged" from "gave up".
        assert_ne!(r.stop, LmStop::Budget);
        // Degenerate and malformed inputs return before iterating.
        let empty = solve_lm(&[], &|_: &[f64]| vec![1.0], &|_: &[f64]| {
            DMatrix::zeros(0, 0)
        });
        assert_eq!(empty.stop, LmStop::Degenerate);
        let nan = solve_lm(&[1.0], &|_: &[f64]| vec![f64::NAN], &|_: &[f64]| {
            DMatrix::from_row_slice(1, 1, &[1.0])
        });
        assert_eq!(nan.stop, LmStop::NonFinite);
    }

    #[test]
    fn solve_lm_stops_the_anchored_phase_before_the_polish() {
        // Both phases always run: the polish is the driver's second pass, not a
        // budget fallback. Pinning it here keeps a future change from turning
        // the anchored bias into the final answer.
        let f = |x: &[f64]| vec![x[0] - 1.0, x[1] - 2.0, x[0] + x[1] - 3.0];
        let jac = |_: &[f64]| DMatrix::from_row_slice(3, 2, &[1.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
        let r = solve_lm(&[0.0, 0.0], &f, &jac);
        assert_eq!(r.stop_phase, 1, "the polish did not run: {:?}", r.stop);
        assert_ne!(r.stop, LmStop::Budget);
    }

    #[test]
    fn a_converged_solve_reports_a_finite_jacobian() {
        let (x0, f, jac) = two_d();
        let r = solve_lm(&x0, &f, &jac);
        assert!(r.jacobian_finite);
        let r = solve_lm_sparse(&[0.0], &|x: &[f64]| vec![x[0] - 5.0], &|_: &[f64]| {
            vec![vec![(0, 1.0)]]
        });
        assert!(r.jacobian_finite);
    }

    #[test]
    fn the_scaled_finite_difference_step_tracks_the_problem_length() {
        // x^3 at the origin has a zero derivative, so the whole finite-
        // difference entry is the stencil's truncation error h^2: the unit
        // floor steps 6e-6 and the 1e-3-scale floor 6e-9, a million times
        // tighter. That is exactly the step a 0.001-wide drawing needs.
        let f = |x: &[f64]| vec![x[0].powi(3)];
        let unit = fd_jacobian(&f, &[0.0], 1)[(0, 0)];
        let scaled = fd_jacobian_scaled(&f, &[0.0], 1, 1e-3)[(0, 0)];
        assert!(unit > 0.0, "the fixture stopped reading truncation error");
        let ratio = unit / scaled;
        assert!(
            (ratio / 1e6 - 1.0).abs() < 1e-3,
            "the floor did not follow the scale: unit {unit:e}, scaled {scaled:e}"
        );
    }
}

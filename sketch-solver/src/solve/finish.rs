//! The contract finish: a precision pass over a solve that already reads
//! satisfied. See [`finish_contract`].

use super::system::System;
use super::{norm, satisfied};
use crate::residuals::{worst_misses, RowClass};
use crate::tolerance::RANK_TOL;
use nalgebra::DMatrix;
use solver_core::lm::LmBlocksResult;

/// Iteration budget of the contract finish.
///
/// The finish starts from a solve that already reads satisfied, which on a
/// well-conditioned sketch leaves a row width or two to close; a Gauss-Newton
/// step with a full-rank row set lands it in one. The cap only bounds a
/// near-degenerate row set (a tangency pair whose curvature has collapsed),
/// where the step stops shrinking and the stagnation test ends the loop first.
const FINISH_STEPS: u32 = 8;

/// Largest per-param finish step, as a share of the sketch scale. A step is a
/// correction to rows the solve already reads satisfied, so a legitimate one is
/// at most the verdict width (`1e-7 * scale`) and normally far smaller. A
/// singular value just above `RANK_TOL` (1e-6) amplifies a row miss by ~1e6,
/// which can turn a nanometre into a visible move along a nearly free
/// direction: those steps are rejected, and the row stays honestly above the
/// contract instead of the geometry being yanked. Ten times the verdict width
/// leaves every real correction room.
///
/// The cap reads every param delta as a WORLD LENGTH, whatever the param means.
/// An arc's endpoint angles and an ellipse's rotation are degrees, so the same
/// numeric cap allows `pi/180` of the angular move a radian-valued one would:
/// their effective angular allowance is 57.3x tighter. That is accepted rather
/// than corrected by an angular variant, because a legitimate angle correction
/// is tiny in radians: the angular rows are the contract's own
/// (`1e-12 * seed_len`), so closing one from the verdict width needs ~1e-7 rad,
/// i.e. ~1.7e-9 of a degree, orders under the tightened cap at any modelled
/// scale. Only a large angle move is refused, and a large angle move is never a
/// precision tightening.
///
/// The same cap refuses a correction whose singular value is under ~0.1: a row
/// miss at the verdict width (`1e-7 * scale`) divided by it asks for more than
/// `1e-6 * scale`. Both refusals cost precision, and the wire reports the loss
/// honestly as the realised miss above the contract.
pub(super) const FINISH_STEP_REL: f64 = 1e-6;

/// The contract finish's outcome: how many steps it took and the precision the
/// part's rows reached. `angular_miss` is radians (the largest
/// `|row| / seed_len` over angular rows); `linear_miss` is the largest
/// positional row in document units. Both NaN when there is no measured miss
/// for the shipped params: the solve never reached the finish, or its finished
/// result was restored (it would have flipped the verdict).
pub(super) struct Finish {
    pub steps: u32,
    pub angular_miss: f64,
    pub linear_miss: f64,
}

impl Finish {
    pub fn unsatisfied() -> Finish {
        Finish {
            steps: 0,
            angular_miss: f64::NAN,
            linear_miss: f64::NAN,
        }
    }

    /// True when the finish left a measured miss: a satisfied solve whose rows
    /// it read (step count can be zero, the rows were already inside the
    /// contract). Not "it ran": a result restored after the post-finish guard
    /// has no measured miss for the params it ships, so it reports NaN.
    pub fn has_measured_miss(&self) -> bool {
        !(self.angular_miss.is_nan() && self.linear_miss.is_nan())
    }
}

/// Drive the solved rows to the kernel precision contract with minimum-norm
/// Gauss-Newton steps on the residual rows alone, no seed anchor.
///
/// The plain solve stops where LM's OWN stop tests say so: a relative step, a
/// relative cost drop, or a small gradient. Those are verdict tests, sized from
/// the solver's noise, not from the kernel's absolute widths, and a row can sit
/// above `OCC_ANGULAR * seed_len` with the solve still reading satisfied (on a
/// 0.01 mm eight-line chain the polish leaves a 2.66e-9 rad angular row, 2600x
/// the contract). This phase applies the contract's own target to each row.
///
/// It runs with NO anchor. The anchor is what keeps a free direction near the
/// seed, and dropping it outright is the trap the knowledge base records (a
/// vertical line through a point slid to 3e4): LM with large residuals follows
/// the free valley. A MINIMUM-NORM step is the safe form of the same removal:
/// `dx = -J⁺r` has no component in the null space to first order, so
/// directions the rows leave free stay where the anchored solve put them, while
/// the constrained directions close. The free-direction pin is
/// `finish_does_not_move_free_directions`.
///
/// A step is accepted only when it strictly lowers the largest scaled row miss,
/// so the finish can never make a solve worse than it found it; a step that
/// does not shrink it stops the loop (stagnation). The caller re-derives the
/// status pass from the finished params.
pub(super) fn finish_contract(system: &System, q: &mut [f64]) -> Finish {
    let mut best = max_contract_miss(system, q);
    // An entity the seed already made invalid (a zero radius) must not veto
    // every trial: the finish is not allowed to introduce a NEW invalid entity,
    // but it can still tighten rows on valid geometry beside one.
    let baseline_invalid = system.invalid_geometry(q);
    let step_cap = FINISH_STEP_REL * system.space.problem.scale();
    let mut steps = 0;
    while steps < FINISH_STEPS && best > 1.0 {
        let jacobians = system.jacobians(q);
        if !jacobians.iter().flatten().all(|v| v.is_finite()) {
            break;
        }
        let residual = system.residuals(q);
        let Some(dx) = step_over_blocks(system, &jacobians, &residual) else {
            break;
        };
        // Near-degenerate direction: a singular value just over `RANK_TOL`
        // divides a tiny row by ~1e-6 and asks for a visible move along a nearly
        // free direction. A correction this large is not a precision tightening.
        if step_cap <= 0.0 || dx.iter().any(|d| d.abs() > step_cap) {
            break;
        }
        let mut trial = q.to_vec();
        for (t, d) in trial.iter_mut().zip(&dx) {
            *t += d;
        }
        // A smaller row miss is not worth handing the caller a radius driven
        // through zero: the step is accepted only if the trial introduces no
        // invalid entity the pre-finish geometry did not already have.
        if trial.iter().any(|v| !v.is_finite())
            || system
                .invalid_geometry(&trial)
                .iter()
                .any(|index| !baseline_invalid.contains(index))
        {
            break;
        }
        let trial_miss = max_contract_miss(system, &trial);
        // A step that does not strictly lower the worst row is stagnation: keep
        // the best params and stop, so the finish never makes a solve worse.
        if trial_miss >= best {
            break;
        }
        q.copy_from_slice(&trial);
        best = trial_miss;
        steps += 1;
    }
    let (angular_miss, linear_miss) = worst_misses(&system.contract_rows(q));
    Finish {
        steps,
        angular_miss,
        linear_miss,
    }
}

/// The largest row miss as a multiple of its contract target: at or under 1
/// every targeted row is inside the contract. `Parameter` rows have no target
/// (a degree-valued shape scalar) and are skipped; an `Unclassified` row is a
/// classification failure, so it reads as infinite and no step is accepted on
/// it.
fn max_contract_miss(system: &System, q: &[f64]) -> f64 {
    let mut worst = 0.0_f64;
    for (residual, class) in system.contract_rows(q) {
        if class == RowClass::Unclassified {
            return f64::INFINITY;
        }
        let target = class.target();
        if target > 0.0 {
            let ratio = residual.abs() / target;
            if !ratio.is_finite() {
                return f64::INFINITY;
            }
            worst = worst.max(ratio);
        }
    }
    worst
}

/// The minimum-norm step of the whole system, one decomposition per block. The
/// pseudo-inverse of a block diagonal matrix is the blocks' own, so this is the
/// step of the undivided Jacobian.
fn step_over_blocks(
    system: &System,
    jacobians: &[DMatrix<f64>],
    residual: &[f64],
) -> Option<Vec<f64>> {
    let mut dx = vec![0.0; system.len()];
    for (block, jac) in system.blocks.iter().zip(jacobians) {
        let own: Vec<f64> = block.rows.iter().map(|&r| residual[r]).collect();
        for (&k, d) in block.cols.iter().zip(min_norm_step(jac, &own)?) {
            dx[k] = d;
        }
    }
    Some(dx)
}

/// The minimum-norm least-squares step `dx = -J⁺ r`, from the Jacobian's SVD.
///
/// Singular values at or under `RANK_TOL` are treated as zero: they are the
/// directions the rows do not constrain (the same numerical-rank floor the
/// status pass uses), and including them would turn round-off into a huge
/// step along a free direction. `None` when the decomposition cannot be read.
fn min_norm_step(jac: &DMatrix<f64>, residual: &[f64]) -> Option<Vec<f64>> {
    let n = jac.ncols();
    if n == 0 || jac.nrows() == 0 || residual.len() != jac.nrows() {
        return None;
    }
    let r = nalgebra::DVector::from_column_slice(residual);
    let svd = jac.clone().svd(true, true);
    let (u, v_t) = (svd.u?, svd.v_t?);
    let sv = &svd.singular_values;
    let mut scaled = nalgebra::DVector::zeros(sv.len());
    for (i, &s) in sv.iter().enumerate() {
        if s > RANK_TOL {
            scaled[i] = -u.column(i).dot(&r) / s;
        }
    }
    let dx = v_t.transpose() * scaled;
    if dx.len() != n || dx.iter().any(|v| !v.is_finite()) {
        return None;
    }
    Some(dx.iter().copied().collect())
}

/// Keep the finished LM answer when it still reads as a satisfied, finite
/// solve; otherwise restore the pre-finish params (and re-derive the Jacobian
/// and norm from them) and return false. A precision pass must never turn a
/// green solve red, and its caller reports NaN precision when it does not keep
/// the result.
pub(super) fn keep_finished_else_restore(
    system: &System,
    pre_finish: Vec<f64>,
    result: &mut LmBlocksResult,
) -> bool {
    if result.jacobian_finite && satisfied(result.residual_norm, system.space.problem.scale()) {
        return true;
    }
    result.x = pre_finish;
    reread(system, result);
    false
}

/// Re-derive the Jacobians and residual norm a result carries from its params.
pub(super) fn reread(system: &System, result: &mut LmBlocksResult) {
    result.jacobians = system.jacobians(&result.x);
    result.residual_norm = norm(&system.residuals(&result.x));
    result.jacobian_finite = result.jacobians.iter().flatten().all(|v| v.is_finite())
        && result.residual_norm.is_finite();
}

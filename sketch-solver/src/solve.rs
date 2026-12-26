//! Sketch-solve orchestration: split the sketch into its linked parts, run the
//! LM driver over them, then derive rank, overall status, per-entity status,
//! and per-entity vertex freedom.
//!
//! The crate handles solving only; query/projection resolution and writing
//! solved params back into the doc stay in the TS builder (the "what stays
//! scalar TS" boundary).

use crate::constraints::Ref;
use crate::residuals::Problem;
use crate::tolerance::{seed_keep_tol, verdict_tol};
use crate::{
    Diagnostics, Input, Output, Status, CONSTRAINT_FLAG_AT_EXTREME, CONSTRAINT_FLAG_DROPPED,
    CONSTRAINT_FLAG_REDUNDANT,
};
use finish::{finish_contract, keep_finished_else_restore, reread, Finish};
use nalgebra::DMatrix;
use solver_core::lm::{
    solve_lm_blocks, solve_lm_blocks_held, solve_lm_priced, solve_lm_sparse,
    solve_lm_sparse_anchored, solve_lm_sparse_proximal, LmBlocksResult,
};
use status::Spectrum;
use std::collections::HashSet;
use system::{invalid_geometry, split, stated_curvature, Part, Space, System};

mod finish;
mod status;
mod system;

/// True when a solve's final residual reads as a satisfied system. The width
/// comes from the tolerance ladder (`tolerance::verdict_tol`: the measured
/// multiple of the sketch's resolution); a non-finite norm (malformed
/// residual, singular blow-up) never reads as satisfied.
fn satisfied(residual_norm: f64, scale: f64) -> bool {
    residual_norm.is_finite() && residual_norm <= verdict_tol(scale)
}

/// Drag re-solve regularization. A linear
/// penalty `w*(x - x0)` per param biases the constraint null-space toward the
/// pre-drag state so free DOF do not drift; weights are small vs hard
/// constraints (weight 1) so real constraints always dominate.
const REG_WEIGHT_BASE: f64 = 1e-3;
const REG_WEIGHT_DRAG: f64 = 5e-2;

/// The verdict of one part from its final residual, Jacobian health and
/// rank. A non-finite residual or Jacobian is a failure whatever the rank
/// reads: the rank pass is a placeholder zero then, so it cannot claim the
/// system is constrained.
fn overall_status(
    jacobian_finite: bool,
    residual_norm: f64,
    rank: usize,
    n: usize,
    scale: f64,
) -> Status {
    if !jacobian_finite || !satisfied(residual_norm, scale) {
        Status::Overconstrained
    } else if rank < n {
        Status::Underconstrained
    } else {
        Status::FullyConstrained
    }
}

pub fn solve_sketch(input: &Input) -> Output {
    if input.options.drag_mode {
        return solve_drag(input);
    }
    solve_cold(input, &Problem::with_bodies(input, &|_| 1.0))
}

/// The drag fast path: sparse CG solves, no SVD/rank analysis.
fn solve_drag(input: &Input) -> Output {
    let weights = drag_reg_weights(input, input.params_initial.len());
    // A pull of `w * (x - x0)` per param has Hessian `w²`, the driver's
    // absolute anchor weight.
    let pull = |i: usize| weights[i] * weights[i];
    let problem = Problem::with_bodies(input, &pull);
    let part = Part::whole(&problem);
    let space = Space::new(
        &problem,
        std::slice::from_ref(&part),
        problem.extended_seed(&pull),
    );
    let system = space.system(&part);
    let seed = system.seed();
    let f = |q: &[f64]| system.residuals(q);
    let jac_sp = |q: &[f64]| system.jacobian_rows(q);

    // Satisfiability comes from the CONSTRAINT system alone. Solve it
    // unanchored first: an anchored solve pulls x off the manifold by
    // design, so a satisfiable drag far from a constraint would otherwise
    // read as Overconstrained and the caller would drop the frame, freezing
    // the point instead of sliding it.
    let clean = solve_lm_sparse(&seed, &f, &jac_sp);

    // Drag only operates when there are free DOF; we assume underconstrained
    // without calling the expensive matrix_rank SVD.
    // A non-finite norm or Jacobian is an unsatisfiable/malformed solve, not
    // a clean underconstrained one: report it as Overconstrained so NaN
    // never reads as success.
    let status = if satisfied(clean.residual_norm, problem.scale()) && clean.jacobian_finite {
        Status::Underconstrained
    } else {
        Status::Overconstrained
    };

    // Second pass: the driver-owned seed anchor pulls free DOF toward the
    // pre-drag state. The driver anchors toward its seed, so seed from the
    // pre-drag x0: that is the cursor/pre-drag gauge reference, and the
    // anchored solve starts from it with the constraint residual pulling
    // onto the manifold. Each pass gets the full iteration budget.
    let solved = if status == Status::Underconstrained {
        let anchor = system.priced(&pull);
        let anchored = solve_lm_sparse_anchored(&seed, &f, &jac_sp, &anchor).x;
        // The anchored result is a compromise that violates the
        // constraints in proportion to the cursor's distance from them (a
        // point dragged 100 off its line sat 0.25 off it). It already
        // picked the spot on the solution set nearest the cursor; a
        // proximal pass from there projects back onto it. Its anchor
        // follows the iterate, so it leaves no bias of its own while still
        // holding the free directions: unanchored, a vertical line through
        // the origin slid its dragged end off to ~1e4.
        solve_lm_sparse_proximal(&anchored, &f, &jac_sp, &anchor).x
    } else {
        clean.x
    };
    system.load(&solved);
    let mut params_solved = space.candidate();

    // The drag path answers with a frame; degenerate solved geometry (an
    // arc radius driven through zero) is not a frame the caller may commit,
    // so it takes the same red verdict as a cold solve.
    let status = if invalid_geometry(&problem, &part.entities, &params_solved).is_empty() {
        status
    } else {
        Status::Overconstrained
    };
    params_solved.truncate(problem.x0.len());

    Output {
        params_solved,
        entity_status: Vec::new(),
        overall_status: status.to_u8(),
        vertex_freedom: Vec::new(),
        // The drag fast path stays untouched: no per-constraint walk at
        // 60 Hz. The caller's count guard expects these empty.
        constraint_flags: Vec::new(),
        constraint_miss: Vec::new(),
        // A drag commit goes through a mutation, not the write-back, so it
        // reads no moved report; keep it empty like the other per-entity
        // arrays.
        entity_moved: Vec::new(),
        diagnostics: Diagnostics {
            residual_norm: clean.residual_norm,
            rank: 0,
            dof: 0,
            iters: clean.iters,
            ms: 0.0,
            // A drag frame carries no precision report: its seed is the
            // previous frame and its verdict is a satisfiability check on
            // the constraint rows, not a settled solve. NaN says so,
            // rather than a 0 that would read as a perfect contract.
            angular_miss: f64::NAN,
            linear_miss: f64::NAN,
        },
    }
}

/// One system after its iteration and contract finish.
struct Solved {
    residual_norm: f64,
    iters: u32,
    finish: Finish,
}

/// Iterate one system to its answer: dense LM, then the contract finish.
/// `curvature_floor` is the curvature of rows solved elsewhere that still sizes
/// this system's damping and anchor (see `stated_curvature`).
fn solve_system(system: &System, curvature_floor: f64) -> Solved {
    let scale = system.space.problem.scale();
    let seed = system.seed();
    // `Problem::new` already baked a signed case A row's side into the seed
    // (the chord's antipode is stationary, so the sign must win before the
    // iteration); every seed reader sees that same angle.
    let f = |q: &[f64]| system.residuals(q);
    let mut result: LmBlocksResult = if system.bodies.is_empty() {
        let jac = |q: &[f64]| system.jacobians(q);
        let solves = |r: &LmBlocksResult| r.jacobian_finite && satisfied(r.residual_norm, scale);
        let first = solve_lm_blocks(&seed, &f, &jac, &system.blocks, curvature_floor);
        // Beside a Group the shapes no longer descend on the Group's own rows,
        // which used to carry some of them over a creep. A second try with the
        // damping a Group gets makes up for that; it only ever replaces a
        // failure, and a sketch without a Group never takes it.
        if curvature_floor > 0.0 && !solves(&first) {
            let again = solve_lm_blocks_held(&seed, &f, &jac, &system.blocks);
            if solves(&again) {
                again
            } else {
                first
            }
        } else {
            first
        }
    } else {
        // A body stands for many params, so the seed anchor prices its
        // unknowns by their number while the damping sees plain lengths.
        let jac = |q: &[f64]| system.jacobians(q).remove(0);
        let prices = system.priced(&|_| 1.0);
        solve_lm_priced(&seed, &f, &jac, &prices, &system.swings()).into()
    };

    // The contract finish runs only on a solve that already reads satisfied
    // with a finite Jacobian: it is a precision tightening, never a rescue, so
    // an unsatisfied system keeps exactly the least-squares answer it had (and
    // the sketch reports NaN precision). It runs before `rebase_arc_branches`;
    // the shipped misses are recomputed afterwards.
    let finish = if satisfied(result.residual_norm, scale) && result.jacobian_finite {
        let pre_finish = result.x.clone();
        let mut finish = finish_contract(system, &mut result.x);
        if finish.steps > 0 {
            // The status pass reads the geometry we ship: rank, freedom and the
            // per-constraint walk all take the finished Jacobian and residual.
            reread(system, &mut result);
            // The finish accepted steps on the contract rows, not on LM's own
            // norm. A nonlinear row set can lower its worst scaled row while the
            // stacked norm crosses the verdict width; a solve must never become
            // unsatisfied because a precision pass ran.
            if !keep_finished_else_restore(system, pre_finish, &mut result) {
                finish = Finish::unsatisfied();
            }
        }
        finish
    } else {
        Finish::unsatisfied()
    };
    system.load(&result.x);
    Solved {
        residual_norm: result.residual_norm,
        iters: result.iters,
        finish,
    }
}

/// Solve every part that has a row, leaving the answers in the space. Shapes
/// without a Group go in lockstep; a part with a body is solved alone.
fn solve_parts(space: &Space, parts: &[Part]) -> Vec<Solved> {
    let (mut ordinary, mut rigid): (Vec<&Part>, Vec<&Part>) =
        parts.iter().partition(|part| part.bodies.is_empty());
    let mut solved = Vec::new();
    ordinary.retain(|part| !part.rows.is_empty());
    if !ordinary.is_empty() {
        let floor = stated_curvature(space.problem, &rigid);
        solved.push(solve_system(&space.lockstep(&ordinary), floor));
    }
    rigid.retain(|part| !part.rows.is_empty());
    for part in rigid {
        solved.push(solve_system(&space.system(part), 0.0));
    }
    solved
}

/// What the answer says about one part.
struct Reading {
    residual_norm: f64,
    jacobian_finite: bool,
    /// `None` when the part has no row: there is no matrix to decompose.
    jacobian: Option<DMatrix<f64>>,
}

impl Reading {
    fn of(space: &Space, part: &Part) -> Reading {
        if part.rows.is_empty() {
            return Reading {
                residual_norm: 0.0,
                jacobian_finite: true,
                jacobian: None,
            };
        }
        let system = space.system(part);
        let q = system.here();
        let residual_norm = norm(&system.residuals(&q));
        let jacobian = system.jacobians(&q).remove(0);
        Reading {
            residual_norm,
            jacobian_finite: residual_norm.is_finite() && jacobian.iter().all(|v| v.is_finite()),
            jacobian: Some(jacobian),
        }
    }
}

/// Cold solve: dense LM, then the status and rank analysis part by part.
///
/// Rank and dof add up over the parts. Whether the sketch is satisfied is read
/// from all its rows at once, at the verdict width of the whole sketch: splitting
/// the matrices must not change a verdict.
fn solve_cold(input: &Input, problem: &Problem) -> Output {
    let parts = split(problem);
    let space = Space::new(problem, &parts, problem.extended_seed(&|_| 1.0));
    let solved = solve_parts(&space, &parts);
    let readings: Vec<Reading> = parts.iter().map(|p| Reading::of(&space, p)).collect();
    let is_satisfied =
        |r: &Reading| r.jacobian_finite && satisfied(r.residual_norm, problem.scale());
    let norms: Vec<f64> = solved.iter().map(|s| s.residual_norm).collect();
    let residual_norm = norm(&norms);
    // Small misses can add up to one that shows although no part's own does.
    // Nothing singles out a culprit then, so every part with rows is unsatisfied.
    let shared_miss =
        !satisfied(residual_norm, problem.scale()) && readings.iter().all(is_satisfied);
    let unsettled = |r: &Reading| !is_satisfied(r) || (shared_miss && r.jacobian.is_some());

    // Case B: an axis distance at an arc's extreme is stationary there and
    // repeats the radius, so it is excluded from the status Jacobian and the
    // SVD reports the first-order truth (one free rotation). The check reads
    // the solved geometry only, never a re-solve; a case A row was rewritten
    // before the iteration and is not reported here. Only a satisfied solve has
    // an extreme to speak of.
    let mut x = space.candidate();
    let stationary: HashSet<usize> = problem.at_extreme_rows(&x).into_iter().collect();
    let wires = problem.constraint_wire_indices();
    let mut at_extreme: HashSet<usize> = HashSet::new();
    for (part, reading) in parts.iter().zip(&readings) {
        if !unsettled(reading) {
            let own = part.constraints.iter().map(|&ci| wires[ci]);
            at_extreme.extend(own.filter(|wire| stationary.contains(wire)));
        }
    }

    // One SVD per part serves the rank and, unless skipped, the whole status
    // pass. A non-finite Jacobian is never handed to it: the decomposition has
    // no answer for NaN (it can spin or panic), so it would wedge the worker.
    // That part has no trustworthy rank either.
    let want_null = !input.options.skip_status_pass;
    let spectra: Vec<Option<Spectrum>> = parts
        .iter()
        .zip(&readings)
        .map(|(part, reading)| {
            let jacobian = reading.jacobian.as_ref()?;
            if !reading.jacobian_finite {
                return Some(Spectrum::non_finite());
            }
            let excluded = |ci: usize| at_extreme.contains(&wires[ci]);
            let n = part.unknowns.len();
            Some(if part.constraints.iter().any(|&ci| excluded(ci)) {
                let system = space.system(part);
                let kept = system.jacobian_keeping(&system.here(), &|ci| !excluded(ci));
                Spectrum::of(&kept, n, want_null)
            } else {
                Spectrum::of(jacobian, n, want_null)
            })
        })
        .collect();
    let rank_of = |k: usize| spectra[k].as_ref().map_or(0, |s| s.rank);

    // A solve may satisfy the (periodic) arc angle rows a whole turn away from
    // the authored spelling. That is the same geometry but a different branch
    // to the document's "CCW from a0 to a1" reading, so put it back.
    problem.rebase_arc_branches(&mut x);

    // Fully constrained means zero remaining DOF: the rank of the constraint
    // Jacobian reaches the unknown count. Every grounding constraint (fixed,
    // pinned_mask, equality pins, coincident-to-origin) already contributes its
    // own Jacobian rows, so the rank reflects them directly. We deliberately do
    // not forgive a "rigid-body" DOF allowance here: a point pinned to the
    // origin still leaves the geometry free to rotate about it, and that
    // rotation is a real, removable DOF (e.g. a horizontal/angle constraint),
    // not an unconstrainable gauge freedom.
    //
    // A solved radius is a magnitude. The solver's radius parameter is signed,
    // and a degenerate basin can drive an arc (or circle) through zero and out
    // the other side: the classic answer to the stale-length fillet. That
    // output is not a sketch the rest of the pipeline can use (a negative radius
    // has no OCC circle, and the area builder used to read a negative curve
    // length), so it is an unsatisfied solve, not a valid underconstrained one.
    // Every constraint that touches the degenerate entity is named, which is the
    // only causal information the residual stack has.
    let mut invalid: Vec<usize> = Vec::new();
    let statuses: Vec<Status> = parts
        .iter()
        .zip(&readings)
        .enumerate()
        .map(|(k, (part, reading))| {
            let bad = invalid_geometry(problem, &part.entities, &x);
            let sound = bad.is_empty();
            invalid.extend(bad);
            if !sound || unsettled(reading) {
                Status::Overconstrained
            } else {
                overall_status(
                    reading.jacobian_finite,
                    reading.residual_norm,
                    rank_of(k),
                    part.unknowns.len(),
                    problem.scale(),
                )
            }
        })
        .collect();
    let status = if statuses.contains(&Status::Overconstrained) {
        Status::Overconstrained
    } else if statuses.contains(&Status::Underconstrained) {
        Status::Underconstrained
    } else {
        Status::FullyConstrained
    };

    // The wire reports the SHIPPED geometry, measured after the arc rebase, so
    // the number a caller recomputes from `params_solved` is exactly this one.
    // An overconstrained solve (including one whose seed already held invalid
    // geometry) has no precision to promise: NaN, never the finish's last
    // reading. The measurement must not depend on whether the finish ran or was
    // restored.
    let measured =
        status != Status::Overconstrained && solved.iter().all(|s| s.finish.has_measured_miss());
    let (angular_miss, linear_miss) = if measured {
        problem.contract_misses(&x)
    } else {
        (f64::NAN, f64::NAN)
    };

    // Per-constraint verdicts: a satisfied cold solve marks redundancy, an
    // unsatisfied one reports the per-constraint miss so the UI can localise
    // the conflict. Both are cold-path work with no SVD. `skip_status_pass`
    // does not gate them: it skips the per-ENTITY pass, which is a different
    // cost class.
    let mut constraint_flags = vec![0u8; input.constraints.len()];
    let mut constraint_miss = vec![0f64; input.constraints.len()];
    if status == Status::Overconstrained {
        for part in &parts {
            status::constraint_miss(problem, part, &x, &at_extreme, &mut constraint_miss);
        }
        flag_invalid_geometry(problem, &invalid, &mut constraint_miss);
    } else {
        for part in &parts {
            status::redundancy_flags(problem, part, &x, &at_extreme, &mut constraint_flags);
        }
        // The excluded row is redundant at first order (it repeats the radius)
        // and at an extreme (it cannot hold the angle). Naming both keeps every
        // non-driver path consistent and says why.
        for &wire in &at_extreme {
            if let Some(flag) = constraint_flags.get_mut(wire) {
                *flag |= CONSTRAINT_FLAG_REDUNDANT | CONSTRAINT_FLAG_AT_EXTREME;
            }
        }
    }
    mark_dropped_constraints(problem, &mut constraint_flags);

    let (mut entity_status, mut vertex_freedom) = (Vec::new(), Vec::new());
    if want_null {
        // A stale entity whose block runs past the param buffer is in no part;
        // it takes the sketch's own verdict.
        entity_status = vec![status.to_u8(); input.entities.len()];
        vertex_freedom = vec![0.0; input.entities.len() * 2];
        for (k, part) in parts.iter().enumerate() {
            let spectrum = spectra[k].as_ref();
            status::entity_status(&space, part, &x, statuses[k], spectrum, &mut entity_status);
            if let Some(spectrum) = spectrum {
                status::vertex_freedom(&space, &x, part, spectrum, &mut vertex_freedom);
            }
        }
    }

    let unknowns: usize = parts.iter().map(|part| part.unknowns.len()).sum();
    // A non-finite Jacobian anywhere leaves no usable rank: report rank and dof
    // 0, the same reading the mate solver gives a poisoned Jacobian, rather
    // than a count that would tell the UI those params are free.
    let finite = readings.iter().all(|r| r.jacobian_finite);
    let rank: usize = if finite {
        (0..parts.len()).map(rank_of).sum()
    } else {
        0
    };
    x.truncate(problem.x0.len());
    let entity_moved = entity_moved(input, &problem.x0, &x);
    Output {
        params_solved: x,
        entity_status,
        overall_status: status.to_u8(),
        vertex_freedom,
        constraint_flags,
        constraint_miss,
        entity_moved,
        diagnostics: Diagnostics {
            residual_norm,
            rank: rank as u32,
            dof: if finite { (unknowns - rank) as u32 } else { 0 },
            iters: solved.iter().map(|s| s.iters).sum(),
            // Wall-clocks are measured by the JS host (it has
            // performance.now()); the crate has no portable clock on
            // wasm32-unknown-unknown.
            ms: 0.0,
            // The realised precision of the shipped geometry (NaN when some
            // part never reached the finish).
            angular_miss,
            linear_miss,
        },
    }
}

/// Per-param drag regularization weights. Every param gets `REG_WEIGHT_BASE`;
/// the params inside a drag anchor's run get the firmer `REG_WEIGHT_DRAG`. The
/// contract carries the runs themselves (a whole entity, or one point's pair),
/// because a group drag holds several elements and a point member must not
/// firm up the other end of its line. A run that runs past the buffer, or whose
/// offset arithmetic would overflow on 32-bit targets, is skipped on its own and
/// leaves the base pull, exactly the old out-of-range anchor handling. The
/// caller squares these into the driver's absolute anchor weights.
fn drag_reg_weights(input: &Input, n: usize) -> Vec<f64> {
    let mut weights = vec![REG_WEIGHT_BASE; n];
    for anchor in &input.options.drag_anchors {
        let start = anchor.param_offset as usize;
        let Some(end) = start
            .checked_add(anchor.param_count as usize)
            .filter(|&end| end <= n)
        else {
            continue;
        };
        for w in &mut weights[start..end] {
            *w = REG_WEIGHT_DRAG;
        }
    }
    weights
}

/// Flag every input constraint the `Problem` build did not keep.
///
/// The survivors filter is the crate's "drop, do not panic" contract: a stale
/// ref or an operand whose kind cannot supply the slots its builder reads would
/// index off the end, so the whole constraint is removed before any row exists.
/// A dropped constraint is a fact the host must report, not a silent absence,
/// so the wire says which input positions never reached the residual stack.
fn mark_dropped_constraints(problem: &Problem, flags: &mut [u8]) {
    let mut survived = vec![false; flags.len()];
    for &wire in problem.constraint_wire_indices() {
        if let Some(flag) = survived.get_mut(wire) {
            *flag = true;
        }
    }
    for (wire, kept) in survived.into_iter().enumerate() {
        if !kept {
            flags[wire] |= CONSTRAINT_FLAG_DROPPED;
        }
    }
}

/// Give every constraint that touches an invalid entity a non-zero miss, so the
/// host's culprit selection names the geometry the solve could not keep. The
/// residual stack itself is satisfied there (that is why the radius escaped),
/// so without this the UI would show an overconstrained sketch with no cause.
fn flag_invalid_geometry(problem: &Problem, invalid: &[usize], miss: &mut [f64]) {
    if invalid.is_empty() {
        return;
    }
    let mut bad = vec![false; invalid.iter().max().map_or(0, |m| m + 1)];
    for &index in invalid {
        if let Some(slot) = bad.get_mut(index) {
            *slot = true;
        }
    }
    let wire = problem.constraint_wire_indices();
    for (ci, constraint) in problem.constraints().iter().enumerate() {
        let touches = constraint.refs.iter().any(|(_, r)| match r {
            Ref::Entity { index, .. } => bad.get(*index as usize).copied().unwrap_or(false),
            Ref::External { .. } => false,
        });
        if !touches {
            continue;
        }
        if let Some(slot) = wire.get(ci).and_then(|&w| miss.get_mut(w)) {
            *slot = slot.max(1.0);
        }
    }
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

fn norm(v: &[f64]) -> f64 {
    dot(v, v).sqrt()
}

/// Per-entity moved report: one bit per entity, LSB-first, set when the cold
/// solve moved that entity by at least half the host's storage quantum. The
/// frontend uses it to keep the document's authored `initial` arrays for
/// entities the solve did not actually move, without a float envelope of its
/// own (see `tolerance::seed_keep_tol` for why the width is absolute).
///
/// A zero (or negative, or non-finite) quantum disables the report: with no
/// storage grid to compare against, the conservative answer is that every
/// entity moved, so the caller installs the solved geometry exactly as it did
/// before this report existed. An entity whose block does not fit the param
/// buffer is also reported moved: no solved value backs it, so no keep is
/// sound. Only stale wire data reaches that branch; the codec and `Problem`
/// already drop it.
fn entity_moved(input: &Input, x0: &[f64], x: &[f64]) -> Vec<u8> {
    let n = input.entities.len();
    let mut mask = vec![0u8; n.div_ceil(8)];
    let tol = seed_keep_tol(input.seed_quantum);
    if tol.is_nan() || tol <= 0.0 {
        for (ei, _) in input.entities.iter().enumerate() {
            mask[ei / 8] |= 1 << (ei % 8);
        }
        return mask;
    }
    for (ei, e) in input.entities.iter().enumerate() {
        let end = e.param_offset.checked_add(e.param_count);
        let unmoved = end.is_some_and(|end| {
            end <= x0.len()
                && end <= x.len()
                && (e.param_offset..end).all(|i| (x[i] - x0[i]).abs() < tol)
        });
        if !unmoved {
            mask[ei / 8] |= 1 << (ei % 8);
        }
    }
    mask
}

#[cfg(test)]
#[path = "solve/extreme.rs"]
mod extreme;
#[cfg(test)]
#[path = "solve/group_verdicts.rs"]
mod group_verdicts;
#[cfg(test)]
#[path = "solve/line_distance.rs"]
mod line_distance;
#[cfg(test)]
#[path = "solve/precision.rs"]
mod precision;
#[cfg(test)]
#[path = "solve/rim_distance.rs"]
mod rim_distance;
#[cfg(test)]
mod tests;

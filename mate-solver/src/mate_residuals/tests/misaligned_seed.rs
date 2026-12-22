//! One axis mate between a pinned and a free part always has a solution, so the
//! descent has to reach it from any seed. The grid covers every axis kind, both
//! flips, either part pinned, a cold start and a Flip toggled on the solved pose
//! (where the axes sit exactly opposite to what the mate now asks).

use super::common::*;
use crate::mate::*;
use crate::mate_residuals::*;

const SEEDS: u64 = 24;

/// How far the grid's anchors sit from their part origins and the parts from the
/// world origin, and the offset the mates author, in drawing units.
#[derive(Debug, Clone, Copy)]
struct Reach {
    anchor: f64,
    place: f64,
    offset: f64,
}

/// Parts whose anchors sit beside their origin.
const NEAR: Reach = Reach {
    anchor: 6.0,
    place: 15.0,
    offset: 2.0,
};

/// What the grid authors on a hinge's roll. Fixed and Sliding always pin theirs.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Roll {
    Plain,
    Locked,
    /// Kept within this many radians of zero.
    Within(f64),
}
use Roll::{Locked, Plain, Within};

/// The kinds with an axis; the hinge once per way its roll can be authored.
const AXIS_KINDS: [(MateKind, Roll); 10] = [
    (MateKind::Fixed, Plain),
    (MateKind::Sliding, Plain),
    (MateKind::Rotating, Plain),
    (MateKind::Rotating, Locked),
    (MateKind::Rotating, Within(0.2)),
    (MateKind::Rotating, Within(1.0)),
    (MateKind::Rotating, Within(2.5)),
    (MateKind::SlidingRotating, Plain),
    (MateKind::Parallel, Plain),
    (MateKind::ParallelPlaneDistance, Plain),
];

fn problem(
    kind: MateKind,
    roll: Roll,
    flip: bool,
    pinned: u8,
    seed: u64,
    reach: Reach,
) -> MateInput {
    let mut draw = Draw(seed * 7919 + 17);
    let mut side = |body: u32| {
        let axis = draw.unit();
        let perp = normalise_axis(&cross3(&axis, &draw.unit()));
        let point = draw.vec(reach.anchor);
        MateRef {
            body_index: body,
            geometry: MateGeometry { point, axis, perp },
            anchor_kind: AnchorKind::Point,
        }
    };
    let (a, b) = (side(0), side(1));
    let angle = draw.next() * std::f64::consts::PI;
    let mut m = mate_with_angle(kind, a, b, flip, reach.offset, 1.0, 0.0, angle);
    m.angle_set = roll == Locked;
    if let Within(limit) = roll {
        (m.limit_min, m.limit_max) = (-limit, limit);
        (m.limit_min_set, m.limit_max_set) = (true, true);
    }
    let mut params_initial = Vec::new();
    for _ in 0..2 {
        params_initial.extend(draw.vec(reach.place));
        let w = draw.unit().map(|c| c * std::f64::consts::PI * draw.next());
        params_initial.extend(quat_exp(&w));
    }
    MateInput {
        bodies: vec![RigidBody; 2],
        params_initial,
        fixed_mask: vec![pinned],
        mates: vec![m],
    }
}

// The roll rows' weight changes with the misalignment, so a slope that forgot it
// is only wrong away from a solution.
#[test]
fn the_roll_rows_have_their_true_slope_at_a_misaligned_pose() {
    for roll in [Locked, Within(0.2)] {
        for seed in 0..SEEDS {
            let p = MateProblem::new(&problem(MateKind::Rotating, roll, false, 0b01, seed, NEAR));
            let y = p.reduced_x0();
            let fd = solver_core::lm::fd_jacobian(&p.residuals_fn(), &y, p.m);
            compare_jacobians(&p.jacobian_reduced(&y), &fd, 1e-4);
        }
    }
}

/// Solve and, when the mate does not hold, record which problem that was.
fn solve_or_note(input: &MateInput, what: &str, seed: u64, failures: &mut Vec<String>) -> Vec<f64> {
    let out = solve_mate(input);
    let held = out.overall_status == MateStatus::FullyConstrained.to_u8()
        || out.overall_status == MateStatus::Underconstrained.to_u8();
    if !held {
        let m = &input.mates[0];
        failures.push(format!(
            "{what} {:?} locked={} limit={} flip={} pinned={} seed={seed}: residual {}, {} iters",
            m.kind,
            m.angle_set,
            m.limit_max,
            m.flip,
            input.fixed_mask[0],
            out.diagnostics.residual_norm,
            out.diagnostics.iters
        ));
    }
    out.params_solved
}

/// Every problem of the grid, solved cold, then handed on with Flip toggled on
/// the solved pose.
fn for_each_toggled(reach: Reach, mut visit: impl FnMut(MateInput, u64, &mut Vec<String>)) {
    let mut failures = Vec::new();
    for (kind, roll) in AXIS_KINDS {
        for flip in [false, true] {
            for pinned in [0b01, 0b10] {
                for seed in 0..SEEDS {
                    let mut input = problem(kind, roll, flip, pinned, seed, reach);
                    input.params_initial = solve_or_note(&input, "cold", seed, &mut failures);
                    input.mates[0].flip = !flip;
                    visit(input, seed, &mut failures);
                }
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} stalls:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn a_satisfiable_axis_mate_converges_cold_and_after_a_flip() {
    for_each_toggled(NEAR, |input, seed, failures| {
        solve_or_note(&input, "toggled", seed, failures);
    });
}

// A part whose anchor sits far from its own origin: a turn swings that anchor
// much further than the mate's axes turn, and the descent crept between the two
// until its iterations ran out. Each length is also tried alone, since a far
// placement and a long offset are levers of their own.
fn converges_at(reach: Reach) {
    for_each_toggled(reach, |input, seed, failures| {
        solve_or_note(&input, "toggled", seed, failures);
    });
}

fn all_at(size: f64) -> Reach {
    Reach {
        anchor: size,
        place: size,
        offset: size,
    }
}

#[test]
fn a_200_unit_lever_converges_cold_and_after_a_flip() {
    converges_at(all_at(200.0));
}

#[test]
fn a_600_unit_lever_converges_cold_and_after_a_flip() {
    converges_at(all_at(600.0));
}

#[test]
fn a_3000_unit_lever_converges_cold_and_after_a_flip() {
    converges_at(all_at(3000.0));
}

#[test]
fn a_far_anchor_alone_converges() {
    converges_at(Reach {
        anchor: 600.0,
        ..NEAR
    });
}

#[test]
fn a_far_placement_alone_converges() {
    converges_at(Reach {
        place: 600.0,
        ..NEAR
    });
}

#[test]
fn a_long_offset_alone_converges() {
    converges_at(Reach {
        offset: 600.0,
        ..NEAR
    });
}

// A pose solved a little loosely, or nudged by hand, sits near the opposite pole
// rather than on it, and at any roll.
#[test]
fn a_seed_tilted_off_the_opposite_pole_converges() {
    for_each_toggled(NEAR, |mut input, seed, failures| {
        let free = if input.fixed_mask[0] == 0b01 { 1 } else { 0 };
        let solved = input.params_initial.clone();
        let mut draw = Draw(seed + 5);
        let tilt = draw.unit();
        let roll = draw.next() * std::f64::consts::PI;
        let m = &input.mates[0];
        let axis = if free == 1 { &m.b } else { &m.a }.geometry.axis;
        let own = quat_exp(&axis.map(|c| c * roll));
        let at = free * 7 + 3;
        let q: [f64; 4] = std::array::from_fn(|k| solved[at + k]);
        for size in [1e-5, 1e-4, 1e-3, 9e-3, 1.1e-2, 0.1] {
            let turn = quat_exp(&tilt.map(|c| c * size));
            input.params_initial[at..at + 4].copy_from_slice(&quat_mul(&turn, &quat_mul(&q, &own)));
            solve_or_note(&input, &format!("tilt {size}"), seed, failures);
        }
    });
}

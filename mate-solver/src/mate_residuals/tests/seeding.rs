//! Seeds the host cannot always fix: an exactly anti-parallel axis pair is a
//! stationary point of the axis residual, and a solve that stalls there must
//! not read as a modelling conflict.

use super::common::*;
use crate::mate::*;
use crate::mate_residuals::*;

/// Body 0 grounded at the origin, body 1 seeded with a half turn about X so
/// its +Z axis points along world -Z, exactly opposite to what a non-flipped
/// rotating mate asks for.
fn antiparallel_input() -> MateInput {
    MateInput {
        bodies: (0..2).map(|_| RigidBody).collect(),
        params_initial: vec![
            0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 3.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
        ],
        fixed_mask: vec![0b0000_0001],
        mates: vec![mate(
            MateKind::Rotating,
            mate_ref(0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Line),
            mate_ref(1, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Line),
            false,
            0.0,
            1.0,
            0.0,
        )],
    }
}

#[test]
fn antiparallel_seed_escapes() {
    let out = solve_mate(&antiparallel_input());
    assert!(
        out.diagnostics.residual_norm < 1e-10,
        "residual={} iters={}",
        out.diagnostics.residual_norm,
        out.diagnostics.iters
    );
}

/// Three parts welded in a ring, seeded 120 degrees of roll apart: one full turn
/// is wound round the ring. All three at one roll satisfies it, but each weld
/// pulls its two parts equally hard, so the descent has nowhere to go.
#[test]
fn stalled_but_satisfiable_reads_not_converged() {
    let anchor = |body| mate_ref(body, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Line);
    let weld = |a, b| mate(MateKind::Fixed, anchor(a), anchor(b), false, 0.0, 1.0, 0.0);
    let mut params_initial = Vec::new();
    for deg in [0.0, 120.0, 240.0] {
        let (qz, qw) = quat_roll_z(deg);
        params_initial.extend([0.0, 0.0, 0.0, 0.0, 0.0, qz, qw]);
    }
    let input = MateInput {
        bodies: vec![RigidBody; 3],
        params_initial,
        fixed_mask: vec![0b0000_0001],
        mates: vec![weld(0, 1), weld(1, 2), weld(2, 0)],
    };
    let out = solve_mate(&input);
    assert_eq!(out.overall_status, MateStatus::NotConverged.to_u8());
}

/// Two welds pinning B to two different places on a grounded A can never both
/// hold, whatever the seed: that stays a real conflict.
#[test]
fn contradictory_welds_stay_overconstrained() {
    let mut input = antiparallel_input();
    input.params_initial[10] = 0.0;
    input.params_initial[13] = 1.0;
    let weld = |x: f64| {
        mate(
            MateKind::Fixed,
            mate_ref(0, x, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Line),
            mate_ref(1, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Line),
            false,
            0.0,
            1.0,
            0.0,
        )
    };
    input.mates = vec![weld(0.0), weld(5.0)];
    let out = solve_mate(&input);
    assert_eq!(out.overall_status, MateStatus::Overconstrained.to_u8());
}

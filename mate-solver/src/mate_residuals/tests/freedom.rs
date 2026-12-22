//! Per-body freedom (`MateOutput::free_dof`): the rank of each body's block of
//! the Jacobian's null space, per mate kind, through a chain, under redundancy
//! and at a nanometre drawing scale.

use super::common::*;
use crate::mate::*;
use crate::mate_residuals::*;

const IDENTITY: [f64; 7] = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0];

/// Seeds for `n` bodies, body `i` translated to `at[i]` with no rotation.
fn seeds(at: &[[f64; 3]]) -> Vec<f64> {
    at.iter()
        .flat_map(|p| [p[0], p[1], p[2], 0.0, 0.0, 0.0, 1.0])
        .collect()
}

/// A mate of `kind` between body `a` and body `b`, both anchored at their own
/// local `pa` / `pb` on the +Z axis.
fn z_mate(kind: MateKind, a: u32, pa: [f64; 3], b: u32, pb: [f64; 3]) -> Mate {
    let anchor = match kind {
        MateKind::Spherical => AnchorKind::Point,
        MateKind::Fixed => AnchorKind::Plane,
        _ => AnchorKind::Cylinder,
    };
    mate(
        kind,
        mate_ref(a, pa[0], pa[1], pa[2], 0.0, 0.0, 1.0, anchor),
        mate_ref(b, pb[0], pb[1], pb[2], 0.0, 0.0, 1.0, anchor),
        false,
        0.0,
        1.0,
        0.0,
    )
}

/// Body 0 grounded at the origin, body 1 seeded on the mate at the origin.
fn one_mate(kind: MateKind) -> MateInput {
    MateInput {
        bodies: (0..2).map(|_| RigidBody).collect(),
        params_initial: seeds(&[[0.0; 3], [0.0; 3]]),
        fixed_mask: vec![0b0000_0001],
        mates: vec![z_mate(kind, 0, [0.0; 3], 1, [0.0; 3])],
    }
}

/// Body 1 hinged to ground about Z at the origin, body 2 hinged to body 1
/// about a parallel axis `10 * scale` along X.
fn two_link_chain(scale: f64) -> MateInput {
    let arm = 10.0 * scale;
    MateInput {
        bodies: (0..3).map(|_| RigidBody).collect(),
        params_initial: seeds(&[[0.0; 3], [0.0; 3], [arm, 0.0, 0.0]]),
        fixed_mask: vec![0b0000_0001],
        mates: vec![
            z_mate(MateKind::Rotating, 0, [0.0; 3], 1, [0.0; 3]),
            z_mate(MateKind::Rotating, 1, [arm, 0.0, 0.0], 2, [0.0; 3]),
        ],
    }
}

#[test]
fn an_unmated_free_body_has_all_six() {
    let input = MateInput {
        bodies: (0..2).map(|_| RigidBody).collect(),
        params_initial: [IDENTITY, IDENTITY].concat(),
        fixed_mask: vec![0b0000_0001],
        mates: vec![],
    };
    assert_eq!(solve_mate(&input).free_dof, vec![0, 6]);
}

#[test]
fn each_mate_kind_leaves_its_joint_freedom() {
    for (kind, free) in [
        (MateKind::Fixed, 0),
        (MateKind::Rotating, 1),
        (MateKind::Sliding, 1),
        (MateKind::SlidingRotating, 2),
        (MateKind::Spherical, 3),
    ] {
        let out = solve_mate(&one_mate(kind));
        assert_eq!(out.free_dof, vec![0, free], "{kind:?}");
        // The per-body count of the only free body is the assembly's dof.
        assert_eq!(out.diagnostics.dof, free as u32, "{kind:?}");
    }
}

#[test]
fn a_chain_link_carries_the_motion_of_the_link_it_hangs_on() {
    let out = solve_mate(&two_link_chain(1.0));
    assert_eq!(out.diagnostics.dof, 2);
    assert_eq!(out.free_dof, vec![0, 1, 2]);
}

#[test]
fn a_gear_pair_shares_one_freedom_between_both_wheels() {
    // Two wheels hinged to ground and geared to each other: one assembly dof,
    // and it turns both, so each wheel reads 1. A small ratio keeps the driven
    // wheel's share well above the block cutoff.
    for ratio in [2.0, 0.01] {
        let input = MateInput {
            bodies: (0..3).map(|_| RigidBody).collect(),
            params_initial: seeds(&[[0.0; 3], [0.0; 3], [30.0, 0.0, 0.0]]),
            fixed_mask: vec![0b0000_0001],
            mates: vec![
                z_mate(MateKind::Rotating, 0, [0.0; 3], 1, [0.0; 3]),
                z_mate(MateKind::Rotating, 0, [30.0, 0.0, 0.0], 2, [0.0; 3]),
                mate(
                    MateKind::CopyRotation,
                    mate_ref(1, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Cylinder),
                    mate_ref(2, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Cylinder),
                    false,
                    0.0,
                    ratio,
                    0.0,
                ),
            ],
        };
        let out = solve_mate(&input);
        assert_eq!(out.diagnostics.dof, 1, "ratio {ratio}");
        assert_eq!(out.free_dof, vec![0, 1, 1], "ratio {ratio}");
    }
}

#[test]
fn a_redundant_pair_creates_no_freedom() {
    let mut input = one_mate(MateKind::Fixed);
    input.mates.push(input.mates[0].clone());
    let out = solve_mate(&input);
    assert_eq!(out.free_dof, vec![0, 0]);
}

#[test]
fn freedom_is_the_same_at_a_nanometre_drawing() {
    for scale in [1e-9, 1e-3, 1.0, 1e3] {
        let out = solve_mate(&two_link_chain(scale));
        assert_eq!(out.free_dof, vec![0, 1, 2], "scale {scale}");
    }
    let weld = solve_mate(&three_spherical_weld_input(1e-9));
    assert_eq!(weld.free_dof, vec![0, 0]);
}

#[test]
fn a_hinge_resting_on_its_stop_can_still_swing_back() {
    // Seeded 5 degrees past a max of 0: the solve lands on the stop, where the
    // one-sided limit row is engaged. It must not count as a held direction.
    for seed_deg in [5.0_f64, 0.0] {
        let mut input = one_mate(MateKind::Rotating);
        input.mates[0].limit_max_set = true;
        input.mates[0].limit_max = 0.0;
        let (qz, qw) = quat_roll_z(seed_deg);
        input.params_initial[12] = qz;
        input.params_initial[13] = qw;
        let out = solve_mate(&input);
        assert_eq!(out.free_dof, vec![0, 1], "seed {seed_deg}");
    }
}

#[test]
fn a_conflict_measures_nothing() {
    // Two welds that disagree by 5 units: no pose satisfies both, so a
    // "held" reading there would be a fact about no assembly at all.
    let mut input = one_mate(MateKind::Fixed);
    let mut other = input.mates[0].clone();
    other.offset = [0.0, 0.0, 5.0];
    input.mates.push(other);
    let out = solve_mate(&input);
    assert_eq!(out.overall_status, MateStatus::Overconstrained.to_u8());
    assert_eq!(out.free_dof, vec![0, FREE_DOF_UNKNOWN]);
}

#[test]
fn unmated_bodies_skip_the_decomposition() {
    // 400 loose bodies beside one hinge: only the hinged body's component is
    // decomposed, so this stays a 6-column problem, not a 2400-column one.
    let n = 402;
    let mut at = vec![[0.0; 3]; n];
    for (i, p) in at.iter_mut().enumerate().skip(2) {
        *p = [i as f64, 0.0, 0.0];
    }
    let input = MateInput {
        bodies: (0..n).map(|_| RigidBody).collect(),
        params_initial: seeds(&at),
        fixed_mask: {
            let mut mask = vec![0u8; n.div_ceil(8)];
            mask[0] = 1;
            mask
        },
        mates: vec![z_mate(MateKind::Rotating, 0, [0.0; 3], 1, [0.0; 3])],
    };
    let out = solve_mate(&input);
    assert_eq!(out.free_dof[..2], [0, 1]);
    assert!(out.free_dof[2..].iter().all(|&f| f == 6));
}

#[test]
fn separate_clusters_are_measured_on_their_own() {
    // A hinge to ground and a free pair joined by a spherical mate: the pair is
    // its own component, 6 + 3 directions, so each of its bodies reads 6.
    let input = MateInput {
        bodies: (0..4).map(|_| RigidBody).collect(),
        params_initial: seeds(&[[0.0; 3], [0.0; 3], [9.0, 0.0, 0.0], [9.0, 0.0, 0.0]]),
        fixed_mask: vec![0b0000_0001],
        mates: vec![
            z_mate(MateKind::Rotating, 0, [0.0; 3], 1, [0.0; 3]),
            z_mate(MateKind::Spherical, 2, [0.0; 3], 3, [0.0; 3]),
        ],
    };
    let out = solve_mate(&input);
    assert_eq!(out.diagnostics.dof, 1 + 9);
    assert_eq!(out.free_dof, vec![0, 1, 6, 6]);
}

#[test]
fn a_live_tick_measures_nothing() {
    let out = solve_mate_live(&two_link_chain(1.0), None);
    assert_eq!(out.free_dof, vec![FREE_DOF_UNKNOWN; 3]);
}

#[test]
fn a_wide_jacobian_keeps_the_directions_it_has_no_rows_for() {
    // Three free bodies on one spherical mate: 3 rows against 18 columns, so
    // the thin SVD's V is missing 15 null directions the padding restores.
    let input = MateInput {
        bodies: (0..4).map(|_| RigidBody).collect(),
        params_initial: seeds(&[[0.0; 3], [0.0; 3], [5.0, 0.0, 0.0], [0.0, 5.0, 0.0]]),
        fixed_mask: vec![0b0000_0001],
        mates: vec![z_mate(MateKind::Spherical, 0, [0.0; 3], 1, [0.0; 3])],
    };
    let out = solve_mate(&input);
    assert_eq!(out.free_dof, vec![0, 3, 6, 6]);
}

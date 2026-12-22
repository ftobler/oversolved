//! Mates in chains and loops on parts much larger than one drawing unit. The
//! host places every part a tree of mates reaches before the solve, so these are
//! the assemblies whose convergence rests on the descent alone.

use super::common::*;
use crate::mate::*;
use crate::mate_residuals::*;
use MateKind::*;

/// A mate between two bodies by index; body 0 is the pinned one.
type Link = (u32, u32, MateKind);

/// Bodies placed at random and mated so that placement satisfies every mate,
/// then each free body knocked off it: turned by `turn` radians and shifted by
/// `shift * size`. A solution therefore always exists.
fn knocked_apart(links: &[Link], seed: u64, size: f64, turn: f64, shift: f64) -> MateInput {
    let mut draw = Draw(seed * 7919 + 17);
    let n_bodies = 1 + links.iter().map(|l| l.0.max(l.1)).max().unwrap_or(0) as usize;
    let mut placed = Vec::new();
    for _ in 0..n_bodies {
        placed.extend(draw.vec(size));
        let angle = draw.next() * 3.0;
        placed.extend(quat_exp(&draw.unit().map(|c| c * angle)));
    }
    let to_local = |body: u32, v: [f64; 3]| {
        let q = &placed[body as usize * 7 + 3..body as usize * 7 + 7];
        rotate_vec(-q[0], -q[1], -q[2], q[3], &v)
    };
    let mut mates = Vec::new();
    for &(a, b, kind) in links {
        let point = draw.vec(size);
        let axis = draw.unit();
        let perp = normalise_axis(&cross3(&axis, &draw.unit()));
        let flip = draw.next() > 0.0;
        let side = |body: u32, sign: f64| {
            let t = &placed[body as usize * 7..body as usize * 7 + 3];
            MateRef {
                body_index: body,
                geometry: MateGeometry {
                    point: to_local(body, [point[0] - t[0], point[1] - t[1], point[2] - t[2]]),
                    axis: to_local(body, axis.map(|c| c * sign)),
                    perp: to_local(body, perp),
                },
                anchor_kind: AnchorKind::Point,
            }
        };
        let (side_a, side_b) = (side(a, 1.0), side(b, axis_sign(flip)));
        mates.push(mate(kind, side_a, side_b, flip, 0.0, 1.0, 0.0));
    }
    let mut params_initial = placed.clone();
    for body in params_initial.chunks_exact_mut(7).skip(1) {
        let slide = draw.vec(size * shift);
        for (c, d) in body.iter_mut().zip(slide) {
            *c += d;
        }
        let knock = quat_exp(&draw.unit().map(|c| c * turn));
        let q: [f64; 4] = std::array::from_fn(|k| body[3 + k]);
        body[3..].copy_from_slice(&quat_mul(&knock, &q));
    }
    MateInput {
        bodies: vec![RigidBody; n_bodies],
        params_initial,
        fixed_mask: vec![0b01],
        mates,
    }
}

fn assert_all_solve(links: &[Link], dof: u32, turn: f64, shift: f64) {
    for size in [6.0, 60.0, 600.0, 3000.0] {
        for seed in 0..50 {
            let out = solve_mate(&knocked_apart(links, seed, size, turn, shift));
            assert!(
                out.overall_status == MateStatus::FullyConstrained.to_u8()
                    || out.overall_status == MateStatus::Underconstrained.to_u8(),
                "{links:?} size={size} seed={seed}: residual {}, {} iters",
                out.diagnostics.residual_norm,
                out.diagnostics.iters
            );
            assert_eq!(
                out.diagnostics.dof, dof,
                "{links:?} size={size} seed={seed}"
            );
        }
    }
}

// Neither part of the second mate is pinned, so both of its levers are live.
#[test]
fn a_mate_between_two_free_parts_solves_at_any_size() {
    for (kind, dof) in [
        (Sliding, 1),
        (SlidingRotating, 2),
        (ParallelPlaneDistance, 3),
    ] {
        assert_all_solve(&[(0, 1, Fixed), (2, 1, kind)], dof, 3.0, 1.0);
        assert_all_solve(&[(0, 1, Fixed), (1, 2, kind)], dof, 3.0, 1.0);
    }
}

#[test]
fn a_hinged_triangle_solves_at_any_size() {
    assert_all_solve(
        &[(0, 1, Rotating), (1, 2, Rotating), (2, 0, Rotating)],
        0,
        0.6,
        0.2,
    );
}

#[test]
fn a_four_part_loop_solves_at_any_size() {
    let balls = [
        (0, 1, Rotating),
        (1, 2, Spherical),
        (2, 3, Spherical),
        (3, 0, Rotating),
    ];
    assert_all_solve(&balls, 2, 0.6, 0.2);
    let mixed = [
        (0, 1, Rotating),
        (1, 2, SlidingRotating),
        (2, 3, Spherical),
        (3, 0, Sliding),
    ];
    assert_all_solve(&mixed, 1, 0.6, 0.2);
}

// The descent counts an angle as an arc; a soft objective's rows stay as they
// were authored, or a part dragged round its hinge would fight the held turn.
#[test]
fn only_a_real_mates_angle_rows_are_weighed_by_the_reach() {
    let side = |body, x| mate_ref(body, x, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Point);
    let real = mate(Rotating, side(0, 0.0), side(1, 250.0), false, 0.0, 1.0, 0.0);
    let soft = mate_weighted(
        Fixed,
        side(0, 0.0),
        side(1, 900.0),
        false,
        0.0,
        1.0,
        0.0,
        0.0,
        1e-3,
    );
    let p = MateProblem::new(&MateInput {
        bodies: vec![RigidBody; 2],
        params_initial: [[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0]; 2].concat(),
        fixed_mask: vec![0b01],
        mates: vec![real, soft],
    });
    let mut want = vec![1.0, 1.0, 1.0, 250.0, 250.0, 250.0];
    want.extend([1.0; 7]);
    assert_eq!(p.row_weights, want);
}

// Two welds that disagree by a turn cannot both hold. The host prints what is
// left over, so it has to be the plain misses, not what the descent weighed.
#[test]
fn a_conflicts_reported_residual_is_unweighted() {
    let side = |body| mate_ref(body, 300.0, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Point);
    let weld = |angle| mate_with_angle(Fixed, side(0), side(1), false, 0.0, 1.0, 0.0, angle);
    let out = solve_mate(&MateInput {
        bodies: vec![RigidBody; 2],
        params_initial: [[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0]; 2].concat(),
        fixed_mask: vec![0b01],
        mates: vec![weld(0.0), weld(0.4)],
    });
    assert_eq!(out.overall_status, MateStatus::Overconstrained.to_u8());
    let misses = out.mate_residuals.iter().map(|r| r * r).sum::<f64>().sqrt();
    assert!((out.diagnostics.residual_norm - misses).abs() < 1e-12);
    assert!(
        (misses - 0.2 * 2.0_f64.sqrt()).abs() < 1e-6,
        "split evenly, got {misses}"
    );
}

// A weld and a ball that disagree in both place and turn have to split a length
// against an angle. That split is what the user sees and what the triad drag
// compares between its attempts, so a large part elsewhere must not move it.
#[test]
fn a_conflict_lands_the_same_whatever_else_is_in_the_assembly() {
    let side = |body, x| mate_ref(body, x, 0.0, 0.0, 0.0, 0.0, 1.0, AnchorKind::Point);
    let weld = mate(Fixed, side(0, 0.0), side(1, 0.0), false, 0.0, 1.0, 0.0);
    let mut above = side(0, 30.0);
    above.geometry.point[1] = 4.0;
    let ball = mate(Spherical, above, side(1, 30.0), false, 0.0, 1.0, 0.0);
    let solve = |far: f64| {
        let hinge = mate(Rotating, side(0, 0.0), side(2, far), false, 0.0, 1.0, 0.0);
        solve_mate(&MateInput {
            bodies: vec![RigidBody; 3],
            params_initial: [[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0]; 3].concat(),
            fixed_mask: vec![0b001],
            mates: vec![weld.clone(), ball.clone(), hinge],
        })
    };
    let (small, large) = (solve(1.0), solve(2000.0));
    assert_eq!(small.overall_status, MateStatus::Overconstrained.to_u8());
    assert_eq!(large.overall_status, MateStatus::Overconstrained.to_u8());
    for k in 7..14 {
        let (a, b) = (small.params_solved[k], large.params_solved[k]);
        assert!(
            (a - b).abs() < 1e-5,
            "param {k}: {a} beside a small part, {b} beside a large one"
        );
    }
}

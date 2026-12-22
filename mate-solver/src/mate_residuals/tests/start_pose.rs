//! The live solve's start pose: where the descent begins, apart from the seeds
//! that stay the reference.

use super::common::*;
use crate::mate::*;
use crate::mate_residuals::*;

/// Twist about Z of one body in a solved buffer, in degrees.
fn twist_deg(params: &[f64], body: usize) -> f64 {
    let o = body * 7;
    (2.0 * params[o + 5].atan2(params[o + 6])).to_degrees()
}

/// A gear pair with both wheels free, wheel A starting 40 degrees on.
fn gear_pair_started() -> (MateInput, Vec<f64>) {
    let mut input = copy_rotation_input(2.0, 10.0, 25.0);
    input.fixed_mask = vec![0];
    let mut start = input.params_initial.clone();
    let half = 50.0_f64.to_radians() / 2.0;
    start[5] = half.sin();
    start[6] = half.cos();
    (input, start)
}

// A start read as the new seed would call A's 40 degrees "no turn yet" and
// leave B standing: the gears would come apart under every drag.
#[test]
fn a_started_gear_still_links_the_turns_made_since_the_seed() {
    let (input, start) = gear_pair_started();
    let out = solve_mate_live(&input, Some(&start));
    let turned_a = twist_deg(&out.params_solved, 0) - 10.0;
    let turned_b = twist_deg(&out.params_solved, 1) - 25.0;
    assert!(turned_a.abs() > 1.0, "A must keep some of its start turn");
    assert!(
        (turned_b - 2.0 * turned_a).abs() < 1e-3,
        "A turned {turned_a}, B turned {turned_b}"
    );
}

// The host bakes what the solve moved off the document's seeds, so a body that
// never left its start has still moved.
#[test]
fn moved_is_measured_from_the_seed_not_the_start() {
    let mut input = grounded_pair();
    input.mates.clear();
    let mut start = input.params_initial.clone();
    start[7] += 5.0;
    let out = solve_mate_live(&input, Some(&start));
    assert_eq!(out.params_solved[7], start[7]);
    assert_eq!(out.moved, vec![0, 1]);
}

#[test]
fn a_grounded_body_ignores_its_start() {
    let input = grounded_pair();
    let mut start = input.params_initial.clone();
    start[0] = 99.0;
    let out = solve_mate_live(&input, Some(&start));
    assert_eq!(out.params_solved[..7], input.params_initial[..7]);
}

/// One grounded body and one free body on a 1:1 gear mate.
fn grounded_pair() -> MateInput {
    copy_rotation_input(1.0, 0.0, 0.0)
}

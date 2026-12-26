//! What a distance between two whole lines holds: the value at both ends of the
//! measured line, so the pair stays parallel. A distance to a point (a line's
//! end, a point entity, a centre) leaves every direction free.

use super::*;
use crate::constraints::{Constraint, ConstraintKind, PointSelector, Ref};
use crate::test_util::*;
use crate::{DragAnchor, Kind, Options, Output, CONSTRAINT_FLAG_REDUNDANT};

const WHOLE: PointSelector = PointSelector::Absent;

fn pair() -> Vec<(crate::constraints::RefRole, Ref)> {
    ab(e_ref(0, WHOLE), e_ref(1, WHOLE))
}

fn distance(value: f64, sign: f64) -> Constraint {
    cons_vs(ConstraintKind::LineDistance, pair(), value, sign)
}

fn parallel() -> Constraint {
    cons(ConstraintKind::Parallel, pair())
}

fn horizontal(index: u32) -> Constraint {
    c_target(ConstraintKind::Horizontal, index, WHOLE)
}

fn two_lines(params: [f64; 8], constraints: Vec<Constraint>) -> Input {
    input(vec![line(0), line(4)], params.to_vec(), constraints)
}

/// The signed distance of both ends of line 1 from line 0.
fn ends(x: &[f64]) -> [f64; 2] {
    let (dx, dy) = (x[2] - x[0], x[3] - x[1]);
    let n = dx.hypot(dy);
    [4, 6].map(|i| ((x[i] - x[0]) * -dy + (x[i + 1] - x[1]) * dx) / n)
}

fn assert_ends(out: &Output, want: f64) {
    for (end, got) in ["start", "end"].iter().zip(ends(&out.params_solved)) {
        assert!((got - want).abs() < 1e-6, "{end} at {got}, wanted {want}");
    }
}

fn redundant(out: &Output) -> Vec<usize> {
    (0..out.constraint_flags.len())
        .filter(|&i| out.constraint_flags[i] & CONSTRAINT_FLAG_REDUNDANT != 0)
        .collect()
}

#[test]
fn a_tilted_line_turns_parallel_on_either_side_and_in_either_direction() {
    for sign in [1.0, -1.0] {
        for reversed in [false, true] {
            let (p, q) = ([1.0, 6.0 * sign], [12.0, 9.0 * sign]);
            let (s, e) = if reversed { (q, p) } else { (p, q) };
            let out = solve_sketch(&two_lines(
                [0.0, 0.0, 10.0, 0.0, s[0], s[1], e[0], e[1]],
                vec![distance(6.5, sign)],
            ));
            assert_eq!(out.overall_status, Status::Underconstrained.to_u8());
            assert_ends(&out, 6.5 * sign);
            // Eight params, the direction and the offset: one freedom fewer
            // than the distance to a single point leaves.
            assert_eq!(out.diagnostics.dof, 6, "sign {sign}, reversed {reversed}");
            // The line keeps the way it was drawn, it does not flip over.
            let x = &out.params_solved;
            assert_eq!(x[6] > x[4], !reversed);
        }
    }
}

#[test]
fn a_distance_to_a_point_leaves_directions_free() {
    let cases = [
        (
            "line end",
            line(4),
            vec![1.0, 4.0, 12.0, 9.0],
            PointSelector::End,
        ),
        (
            "line start",
            line(4),
            vec![1.0, 4.0, 12.0, 9.0],
            PointSelector::Start,
        ),
        ("point", point(4), vec![3.0, 6.0], WHOLE),
        ("circle", ent(Kind::Circle, 4), vec![3.0, 6.0, 2.0], WHOLE),
        (
            "arc centre",
            ent(Kind::Arc, 4),
            vec![3.0, 6.0, 2.0, 0.0, 90.0],
            PointSelector::Center,
        ),
        ("ellipse", ellipse(4), vec![3.0, 6.0, 4.0, 2.0, 20.0], WHOLE),
    ];
    for (name, entity, tail, selector) in cases {
        let mut params = vec![0.0, 0.0, 10.0, 0.0];
        params.extend(&tail);
        let free = tail.len() as u32 - 1;
        let refs = ab(e_ref(0, WHOLE), e_ref(1, selector));
        let constraints = vec![
            c_target(ConstraintKind::Fixed, 0, WHOLE),
            cons_vs(ConstraintKind::LineDistance, refs, 6.5, 1.0),
        ];
        let out = solve_sketch(&input(vec![line(0), entity.clone()], params, constraints));
        assert_eq!(out.diagnostics.dof, free, "{name}");
        if entity.kind == Kind::Line {
            let [start, end] = ends(&out.params_solved);
            assert!((start - end).abs() > 1.0, "{name} turned the line");
        }
    }
}

#[test]
fn lines_already_held_in_direction_keep_the_dimension_normal() {
    let params = [0.0, 0.0, 10.0, 0.0, 1.0, 6.0, 12.0, 6.0];
    let cases = [
        (
            "two horizontals",
            vec![horizontal(0), horizontal(1), distance(6.5, 1.0)],
            vec![],
        ),
        (
            "parallel before",
            vec![parallel(), distance(6.5, 1.0)],
            vec![],
        ),
        (
            "parallel after",
            vec![distance(6.5, 1.0), parallel()],
            vec![1],
        ),
    ];
    for (name, constraints, superfluous) in cases {
        let out = solve_sketch(&two_lines(params, constraints));
        assert_eq!(
            out.overall_status,
            Status::Underconstrained.to_u8(),
            "{name}"
        );
        assert_eq!(redundant(&out), superfluous, "{name}");
        assert_ends(&out, 6.5);
    }
}

#[test]
fn a_parallel_after_the_dimension_reads_redundant_far_from_the_origin() {
    // The redundancy walk compares the two direction rows at 1e-8 relative. A
    // finite difference steps with the coordinate, not the line, so out here
    // only the shared analytic row makes them the same row.
    let (x, y) = (4.0e4, -3.0e4);
    let params = [x, y, x + 9.0, y + 4.0, x - 3.0, y + 6.0, x + 6.0, y + 10.0];
    let out = solve_sketch(&two_lines(params, vec![distance(6.5, 1.0), parallel()]));
    assert_eq!(redundant(&out), vec![1]);
}

#[test]
fn lines_held_at_an_angle_conflict_with_the_distance() {
    let tilt = 10.0f64.to_radians();
    let params = [
        0.0,
        0.0,
        10.0,
        0.0,
        1.0,
        6.5,
        1.0 + 10.0 * tilt.cos(),
        6.5 + 10.0 * tilt.sin(),
    ];
    let angle = cons_vs(ConstraintKind::Angle, pair(), 10.0, 1.0);
    let out = solve_sketch(&two_lines(params, vec![angle, distance(6.5, 1.0)]));
    assert_eq!(out.overall_status, Status::Overconstrained.to_u8());
    // The host blames the largest misses covering 90% of the total, so the
    // distance is a culprit when the angle alone does not reach that.
    let miss = &out.constraint_miss;
    assert!(
        miss[1] > 0.0 && miss[0] < 0.9 * (miss[0] + miss[1]),
        "the distance is not among the culprits: {miss:?}"
    );
}

#[test]
fn a_dragged_end_slides_along_the_held_direction() {
    let mut params = vec![0.0, 0.0, 10.0, 0.0, 1.0, 6.5, 12.0, 6.5];
    let reference = c_target(ConstraintKind::Fixed, 0, WHOLE);
    for step in 0..6 {
        // The cursor pulls the end away and up, as the reported gesture did.
        params[6] = 13.0 + step as f64;
        params[7] = 6.5 + 0.5 * step as f64;
        let mut inp = input(
            vec![line(0), line(4)],
            params.clone(),
            vec![reference.clone(), distance(6.5, 1.0)],
        );
        inp.options = Options {
            drag_mode: true,
            drag_anchors: vec![DragAnchor {
                param_offset: 4,
                param_count: 4,
            }],
            skip_status_pass: true,
        };
        params = solve_sketch(&inp).params_solved;
        for got in ends(&params) {
            assert!((got - 6.5).abs() < 0.05, "step {step}: an end at {got}");
        }
    }
}

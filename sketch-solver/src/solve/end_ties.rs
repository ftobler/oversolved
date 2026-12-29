//! Two ends on each other's curve at a tangent solve to one point (reports
//! 20261228_2301_mangled_sketch_area and 20261228_2302_no_sketch_area).

use super::*;
use crate::constraints::{Constraint, ConstraintKind, PointSelector, Ref};
use crate::test_util::*;
use crate::{DragAnchor, Entity, Kind, Options, Output};

const WHOLE: PointSelector = PointSelector::Absent;
const START: PointSelector = PointSelector::Start;
const END: PointSelector = PointSelector::End;
const ORIGIN: Ref = Ref::External { x: 0.0, y: 0.0 };

// The kite of the reports: two lower sides, two upper sides, a round tip and the
// construction line its centre sits on.
const LOWER_LEFT: u32 = 0;
const LEFT: u32 = 1;
const MIDDLE: u32 = 2;
const RIGHT: u32 = 3;
const LOWER_RIGHT: u32 = 4;
const TIP: u32 = 5;
/// Where the kite's params hold the right side's start and the tip's start angle.
const RIGHT_START: usize = 12;
const TIP_OFFSET: usize = 20;

fn joined(a: Ref, b: Ref) -> Constraint {
    cons(ConstraintKind::Coincident, ab(a, b))
}

fn tangent(a: u32, b: u32) -> Constraint {
    cons(
        ConstraintKind::Tangent,
        ab(e_ref(a, WHOLE), e_ref(b, WHOLE)),
    )
}

/// The two rows of the reports, and the one join they stand for.
fn on_each_other() -> Vec<Constraint> {
    vec![
        joined(e_ref(RIGHT, START), e_ref(TIP, WHOLE)),
        joined(e_ref(TIP, START), e_ref(RIGHT, WHOLE)),
    ]
}

fn end_to_end() -> Vec<Constraint> {
    vec![joined(e_ref(RIGHT, START), e_ref(TIP, START))]
}

/// The first report; `symmetric` adds the two constraints of the second.
fn kite(corner: Vec<Constraint>, symmetric: bool) -> Input {
    let entities: Vec<Entity> = (0..5)
        .map(|i| line(4 * i))
        .chain([ent(Kind::Arc, TIP_OFFSET)])
        .collect();
    let params = if symmetric {
        vec![
            0.0, 0.0, -17.320508, 10.0, // lower left
            -17.320508, 10.0, -8.660254, 25.0, // left
            0.0, 20.0, 0.0, 0.0, // middle
            8.660254, 25.0, 17.320508, 10.0, // right
            17.320508, 10.0, 0.0, 0.0, // lower right
            0.0, 20.0, 10.0, 29.988905, 150.0, // tip
        ]
    } else {
        vec![
            0.0, 0.0, -19.186401, 5.646415, // lower left
            -19.186401, 5.646415, -8.880179, 40.666745, // left
            0.0, 36.068656, 0.0, 0.0, // middle
            9.818851, 37.963426, 14.48314, 13.792703, // right
            14.48314, 13.792703, 0.0, 0.0, // lower right
            0.0, 36.068656, 10.0, 10.906828, 152.625226, // tip
        ]
    };
    let mut rows = corner;
    rows.extend([
        tangent(TIP, RIGHT),
        joined(e_ref(LOWER_LEFT, START), ORIGIN),
        joined(e_ref(LEFT, START), e_ref(LOWER_LEFT, END)),
        c_target(ConstraintKind::Vertical, MIDDLE, WHOLE),
        joined(e_ref(MIDDLE, END), e_ref(LOWER_LEFT, START)),
        joined(e_ref(LOWER_RIGHT, START), e_ref(RIGHT, END)),
        joined(e_ref(LOWER_RIGHT, END), e_ref(LOWER_LEFT, START)),
        cons(
            ConstraintKind::EqualLength,
            ab(e_ref(LOWER_RIGHT, WHOLE), e_ref(LOWER_LEFT, WHOLE)),
        ),
        joined(e_ref(TIP, PointSelector::Center), e_ref(MIDDLE, WHOLE)),
        joined(e_ref(TIP, END), e_ref(LEFT, END)),
        joined(e_ref(MIDDLE, START), e_ref(TIP, PointSelector::Center)),
        cons_vs(
            ConstraintKind::Angle,
            ab(e_ref(LOWER_LEFT, WHOLE), e_ref(LOWER_RIGHT, WHOLE)),
            60.0,
            1.0,
        ),
        cons_v(ConstraintKind::Radius, vec![target(TIP, WHOLE)], 10.0),
        cons(
            ConstraintKind::Normal,
            ab(e_ref(LEFT, WHOLE), e_ref(LOWER_LEFT, WHOLE)),
        ),
        cons_v(
            ConstraintKind::Length,
            vec![target(LOWER_RIGHT, WHOLE)],
            20.0,
        ),
    ]);
    if symmetric {
        rows.push(cons(
            ConstraintKind::Horizontal,
            ab(e_ref(RIGHT, END), e_ref(LEFT, START)),
        ));
        rows.push(tangent(TIP, LEFT));
    }
    input(entities, params, rows)
}

fn corner_gap(x: &[f64]) -> f64 {
    let tip = &x[TIP_OFFSET..];
    let a = tip[3].to_radians();
    let start = [tip[0] + tip[2] * a.cos(), tip[1] + tip[2] * a.sin()];
    (x[RIGHT_START] - start[0]).hypot(x[RIGHT_START + 1] - start[1])
}

/// The marks a user sees, on the constraints past the corner's own rows.
fn marks(out: &Output, corner_rows: usize) -> &[u8] {
    &out.constraint_flags[corner_rows..]
}

#[test]
fn the_reports_solve_as_if_the_ends_were_joined() {
    for symmetric in [false, true] {
        let out = solve_sketch(&kite(on_each_other(), symmetric));
        let want = solve_sketch(&kite(end_to_end(), symmetric));
        assert_eq!(out.overall_status, want.overall_status);
        assert_ne!(out.overall_status, Status::Overconstrained.to_u8());
        assert_eq!(out.diagnostics.rank, want.diagnostics.rank);
        assert_eq!(out.diagnostics.dof, want.diagnostics.dof);
        assert_eq!(out.entity_status, want.entity_status);
        for (i, (got, want)) in out
            .params_solved
            .iter()
            .zip(&want.params_solved)
            .enumerate()
        {
            assert!((got - want).abs() < 1e-6, "param {i}: {got} for {want}");
        }
        let gap = corner_gap(&out.params_solved);
        assert!(gap < 1e-9, "the ends sit {gap:e} apart");
        // The two rows and the tangent carry no mark; the rest reads as joined.
        assert_eq!(&out.constraint_flags[..3], &[0, 0, 0]);
        assert_eq!(marks(&out, 2), marks(&want, 1));
    }
}

#[test]
fn the_symmetric_tip_starts_at_thirty_degrees() {
    let out = solve_sketch(&kite(on_each_other(), true));
    let start = out.params_solved[TIP_OFFSET + 3];
    assert!((start - 30.0).abs() < 1e-7, "{start}");
}

#[test]
fn a_dragged_corner_stays_one_corner() {
    let hard = solve_sketch(&kite(on_each_other(), false)).params_solved;
    let mut seed = hard.clone();
    for step in 1..=20 {
        let mut frame = kite(on_each_other(), false);
        // The cursor takes the line's end; the arc's stays behind.
        seed[RIGHT_START] = hard[RIGHT_START] + 0.05 * step as f64;
        seed[RIGHT_START + 1] = hard[RIGHT_START + 1] - 0.2 * step as f64;
        frame.params_initial = seed;
        frame.params_reference = hard.clone();
        frame.options = Options {
            drag_mode: true,
            drag_anchors: vec![DragAnchor {
                param_offset: RIGHT_START as u32,
                param_count: 2,
            }],
            skip_status_pass: true,
        };
        let out = solve_sketch(&frame);
        assert_eq!(out.overall_status, Status::Underconstrained.to_u8());
        let gap = corner_gap(&out.params_solved);
        assert!(gap < 1e-5, "step {step}: the ends are {gap:e} apart");
        seed = out.params_solved;
    }
    let moved = (seed[RIGHT_START + 1] - hard[RIGHT_START + 1]).abs();
    assert!(moved > 0.1, "the corner followed the cursor: {moved}");
}

/// A line along the top of an r10 arc whose start is at `from` degrees.
fn line_over_arc(line_start_x: f64, from: f64, extra: Vec<Constraint>) -> Input {
    let mut rows = vec![
        joined(e_ref(0, START), e_ref(1, WHOLE)),
        joined(e_ref(1, START), e_ref(0, WHOLE)),
        tangent(0, 1),
    ];
    rows.extend(extra);
    input(
        vec![line(0), ent(Kind::Arc, 4)],
        vec![line_start_x, 10.0, -20.0, 10.0, 0.0, 0.0, 10.0, from, 260.0],
        rows,
    )
}

fn ties(input: &Input) -> bool {
    Problem::new(input).has_end_ties()
}

#[test]
fn only_near_ends_at_a_tangent_are_tied() {
    let near = line_over_arc(0.002, 90.0, vec![]);
    assert!(ties(&near));

    // The arc starts 4 mm further round: the line touches it elsewhere.
    assert!(!ties(&line_over_arc(0.0, 66.0, vec![])));

    let mut no_tangent = near.clone();
    no_tangent.constraints.remove(2);
    assert!(!ties(&no_tangent), "the ends may be two crossings");

    let mut one_way = near;
    one_way.constraints.remove(1);
    assert!(!ties(&one_way), "an end on a curve is free to slide there");
}

#[test]
fn arcs_of_one_circle_keep_their_overlap() {
    let two = input(
        vec![ent(Kind::Arc, 0), ent(Kind::Arc, 5)],
        vec![0.0, 0.0, 10.0, 0.0, 90.0, 0.0, 0.0, 10.0, 88.0, 180.0],
        vec![
            joined(e_ref(0, END), e_ref(1, WHOLE)),
            joined(e_ref(1, START), e_ref(0, WHOLE)),
            tangent(0, 1),
        ],
    );
    assert!(!ties(&two));
}

#[test]
fn arcs_a_dimension_turns_into_one_circle_keep_their_overlap() {
    let two = input(
        vec![ent(Kind::Arc, 0), ent(Kind::Arc, 5)],
        vec![0.0, 0.0, 10.0, 0.0, 91.0, 0.0, -2.0, 12.0, 90.0, 180.0],
        vec![
            joined(e_ref(0, END), e_ref(1, WHOLE)),
            joined(e_ref(1, START), e_ref(0, WHOLE)),
            tangent(0, 1),
            cons_v(ConstraintKind::Radius, vec![target(0, WHOLE)], 10.0),
            cons_v(ConstraintKind::Radius, vec![target(1, WHOLE)], 10.0),
        ],
    );
    assert!(ties(&two), "two radii as drawn");
    let first = solve_sketch(&two);
    let mut again = two.clone();
    again.params_initial = first.params_solved.clone();
    let second = solve_sketch(&again);
    for out in [&first, &second] {
        assert_eq!(out.overall_status, Status::Underconstrained.to_u8());
        assert!((out.params_solved[4] - 91.0).abs() < 1e-3, "{out:?}");
        assert!((out.params_solved[8] - 90.0).abs() < 1e-3, "{out:?}");
    }
    assert_eq!(first.diagnostics.dof, second.diagnostics.dof);
    assert_eq!(first.constraint_flags, second.constraint_flags);
}

/// How often a sketch is solved on its way to an answer.
fn rounds(input: &Input) -> (Output, usize) {
    let count = std::cell::Cell::new(0);
    let out = with_end_ties_where_they_hold(input, Problem::new(input), |problem| {
        count.set(count.get() + 1);
        solve_drag(input, problem, &|_| 1e-6)
    });
    (out, count.get())
}

#[test]
fn a_conflicting_drag_frame_is_solved_once() {
    let mut frame = line_over_arc(
        0.002,
        90.0,
        vec![
            cons_v(ConstraintKind::Radius, vec![target(1, WHOLE)], 10.0),
            cons_v(ConstraintKind::Radius, vec![target(1, WHOLE)], 14.0),
        ],
    );
    frame.options.drag_mode = true;
    let (out, solves) = rounds(&frame);
    assert_eq!(out.overall_status, Status::Overconstrained.to_u8());
    assert_eq!(solves, 1, "no tie explains a miss of millimetres");

    // Held ends a slide apart are the tie's doing, so the rows get their say.
    let from = 90.0 - (0.002_f64 / 10.0).to_degrees();
    let hold = [0, 1].map(|e| c_target(ConstraintKind::Fixed, e, WHOLE));
    let mut held = line_over_arc(0.0, from, hold.to_vec());
    held.options.drag_mode = true;
    let (out, solves) = rounds(&held);
    assert_eq!(out.overall_status, Status::Underconstrained.to_u8());
    assert_eq!(solves, 2);
}

#[test]
fn a_tie_never_turns_a_sketch_red() {
    // Both ends are held, 0.002 apart along the tangent: every stated row is
    // met, and only the tie is not.
    let from = 90.0 - (0.002_f64 / 10.0).to_degrees();
    let held = line_over_arc(
        0.0,
        from,
        vec![
            c_target(ConstraintKind::Fixed, 0, WHOLE),
            c_target(ConstraintKind::Fixed, 1, WHOLE),
        ],
    );
    assert!(ties(&held));
    let out = solve_sketch(&held);
    assert_eq!(out.overall_status, Status::FullyConstrained.to_u8());
    assert!(
        (out.params_solved[7] - from).abs() < 1e-9,
        "the arc kept its end"
    );
}

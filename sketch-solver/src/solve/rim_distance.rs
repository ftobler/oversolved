//! A distance row that names a whole circle or arc measures to its rim, an arc
//! as its full circle. The centre is measured only when `center` is named.

use super::*;
use crate::constraints::{Constraint, ConstraintKind, PointSelector};
use crate::residuals::Problem;
use crate::test_util::*;
use crate::{DragAnchor, Entity, Kind, Options};

const WHOLE: PointSelector = PointSelector::Absent;

/// One measured pair: entity 0 is held, entity 1 answers a new value.
struct Case {
    name: &'static str,
    kind: ConstraintKind,
    entities: Vec<Entity>,
    params: Vec<f64>,
    sign: f64,
    gap: f64,
}

fn case(
    name: &'static str,
    kind: ConstraintKind,
    (first, second): (Kind, Kind),
    params: &[f64],
    sign: f64,
    gap: f64,
) -> Case {
    let entities = vec![
        ent(first, 0),
        ent(second, first.fixed_param_count().unwrap()),
    ];
    Case {
        name,
        kind,
        entities,
        params: params.to_vec(),
        sign,
        gap,
    }
}

fn cases() -> Vec<Case> {
    use ConstraintKind::{LineDistance, PointDistance};
    use Kind::{Arc, Circle, Line, Point};
    let root = 5.0f64.sqrt();
    vec![
        case(
            "point outside a circle",
            PointDistance,
            (Point, Circle),
            &[0.0, 0.0, 6.0, 8.0, 3.0],
            1.0,
            7.0,
        ),
        case(
            "point inside a circle",
            PointDistance,
            (Point, Circle),
            &[0.0, 0.0, 1.0, 2.0, 9.0],
            -1.0,
            9.0 - root,
        ),
        case(
            "point facing an arc",
            PointDistance,
            (Point, Arc),
            &[0.0, 0.0, 6.0, 8.0, 3.0, 180.0, 270.0],
            1.0,
            7.0,
        ),
        case(
            "point behind an arc",
            PointDistance,
            (Point, Arc),
            &[0.0, 0.0, 6.0, 8.0, 3.0, 0.0, 90.0],
            1.0,
            7.0,
        ),
        case(
            "line left of a circle",
            LineDistance,
            (Line, Circle),
            &[0.0, 0.0, 9.0, 0.0, 30.0, 8.0, 3.0],
            1.0,
            5.0,
        ),
        case(
            "line right of a circle",
            LineDistance,
            (Line, Circle),
            &[0.0, 0.0, 9.0, 0.0, 4.0, -8.0, 3.0],
            -1.0,
            5.0,
        ),
        case(
            "line behind an arc",
            LineDistance,
            (Line, Arc),
            &[0.0, 0.0, 9.0, 0.0, 4.0, 8.0, 3.0, 0.0, 90.0],
            1.0,
            5.0,
        ),
        case(
            "circles beside",
            PointDistance,
            (Circle, Circle),
            &[0.0, 0.0, 2.0, 6.0, 8.0, 3.0],
            1.0,
            5.0,
        ),
        case(
            "circle and arc beside",
            PointDistance,
            (Circle, Arc),
            &[0.0, 0.0, 2.0, 6.0, 8.0, 3.0, 0.0, 90.0],
            1.0,
            5.0,
        ),
        case(
            "small circle inside",
            PointDistance,
            (Circle, Circle),
            &[0.0, 0.0, 9.0, 1.0, 2.0, 3.0],
            -1.0,
            6.0 - root,
        ),
        case(
            "small circle outside",
            PointDistance,
            (Circle, Circle),
            &[0.0, 0.0, 3.0, 1.0, 2.0, 9.0],
            -1.0,
            6.0 - root,
        ),
    ]
}

impl Case {
    fn row(&self, value: f64, swap: bool, sign: Option<f64>) -> Constraint {
        let (a, b) = (e_ref(0, WHOLE), e_ref(1, WHOLE));
        // A line distance is stored line first whatever was picked first.
        let refs = if swap && self.kind == ConstraintKind::PointDistance {
            ab(b, a)
        } else {
            ab(a, b)
        };
        Constraint {
            sign,
            ..cons_v(self.kind, refs, value)
        }
    }

    fn solve(&self, mut rows: Vec<Constraint>) -> Output {
        rows.push(c_target(ConstraintKind::Fixed, 0, WHOLE));
        solve_sketch(&input(self.entities.clone(), self.params.clone(), rows))
    }

    /// The gap read off the geometry alone, independent of the residual.
    fn measured(&self, x: &[f64]) -> f64 {
        let split = self.entities[1].param_offset;
        let round = |p: &[f64]| if p.len() > 2 { p[2] } else { 0.0 };
        let (a, b) = (&x[..split], &x[split..]);
        if self.kind == ConstraintKind::LineDistance {
            let (dx, dy) = (a[2] - a[0], a[3] - a[1]);
            let offset = (dx * (b[1] - a[1]) - dy * (b[0] - a[0])) / dx.hypot(dy);
            return self.sign * offset - b[2];
        }
        let d = (b[0] - a[0]).hypot(b[1] - a[1]);
        if self.sign > 0.0 {
            d - round(a) - round(b)
        } else {
            (round(a) - round(b)).abs() - d
        }
    }
}

#[test]
fn a_typed_value_is_the_gap_to_the_rim_on_the_drawn_side() {
    for case in cases() {
        assert!(
            (case.measured(&case.params) - case.gap).abs() < 1e-9,
            "{}",
            case.name
        );
        for swap in [false, true] {
            for value in [case.gap, case.gap * 0.6, case.gap * 1.2] {
                let out = case.solve(vec![case.row(value, swap, Some(case.sign))]);
                let got = case.measured(&out.params_solved);
                assert!(
                    (got - value).abs() < 1e-6,
                    "{}, swap {swap}: {got} for {value}",
                    case.name
                );
                assert_eq!(
                    out.overall_status,
                    Status::Underconstrained.to_u8(),
                    "{}",
                    case.name
                );
                if value == case.gap {
                    for (x, x0) in out.params_solved.iter().zip(&case.params) {
                        assert!((x - x0).abs() < 1e-6, "{} moved as placed", case.name);
                    }
                }
            }
        }
    }
}

#[test]
fn the_gap_stays_when_a_radius_changes() {
    for case in cases() {
        let radius = case.entities[1].param_offset + 2;
        // Smaller only: growing a nested rim past the gap has no solution.
        let resized = case.params[radius] * 0.9;
        let rows = vec![
            case.row(case.gap * 0.5, false, Some(case.sign)),
            cons_v(ConstraintKind::Radius, vec![target(1, WHOLE)], resized),
        ];
        let out = case.solve(rows);
        assert!(
            (out.params_solved[radius] - resized).abs() < 1e-6,
            "{}",
            case.name
        );
        let got = case.measured(&out.params_solved);
        assert!((got - case.gap * 0.5).abs() < 1e-6, "{}: {got}", case.name);
    }
}

#[test]
fn an_absent_sign_keeps_the_drawn_side_of_a_point_distance() {
    for case in cases() {
        if case.kind == ConstraintKind::PointDistance {
            let out = case.solve(vec![case.row(case.gap * 0.6, false, None)]);
            let got = case.measured(&out.params_solved);
            assert!((got - case.gap * 0.6).abs() < 1e-6, "{}: {got}", case.name);
        }
    }
}

#[test]
fn a_dragged_curve_keeps_the_gap() {
    for case in cases() {
        let at = case.entities[1].param_offset;
        let mut params = case.params.clone();
        for step in 0..6 {
            params[at] += 0.4;
            params[at + 1] -= 0.3;
            let mut inp = input(
                case.entities.clone(),
                params.clone(),
                vec![
                    case.row(case.gap, false, Some(case.sign)),
                    c_target(ConstraintKind::Fixed, 0, WHOLE),
                ],
            );
            inp.options = Options {
                drag_mode: true,
                drag_anchors: vec![DragAnchor {
                    param_offset: at as u32,
                    param_count: 2,
                }],
                skip_status_pass: true,
            };
            params = solve_sketch(&inp).params_solved;
            let got = case.measured(&params);
            assert!(
                (got - case.gap).abs() < 0.05,
                "{}, step {step}: {got}",
                case.name
            );
        }
    }
}

#[test]
fn the_analytic_row_matches_finite_differences() {
    for case in cases() {
        for swap in [false, true] {
            // Off the solution, where the residual itself is not zero.
            let inp = input(
                case.entities.clone(),
                case.params.clone(),
                vec![case.row(case.gap * 0.7, swap, Some(case.sign))],
            );
            let problem = Problem::new(&inp);
            let n = case.params.len();
            let analytic = problem.jacobian(&case.params, n);
            assert_eq!(analytic.nrows(), 1, "{}", case.name);
            assert_eq!(
                problem.contract_rows(&case.params).len(),
                1,
                "{}",
                case.name
            );
            for j in 0..n {
                let at = |h: f64| {
                    let mut x = case.params.clone();
                    x[j] += h;
                    problem.residuals(&x)[0]
                };
                let slope = (at(1e-5) - at(-1e-5)) / 2e-5;
                let got = analytic[(0, j)];
                assert!(
                    (got - slope).abs() < 1e-7,
                    "{} col {j}: {got} vs {slope}",
                    case.name
                );
            }
        }
    }
}

#[test]
fn a_named_centre_is_a_point_like_any_other() {
    for (kind, params, want) in [
        (Kind::Circle, vec![0.0, 0.0, 6.0, 8.0, 3.0], 12.0),
        (Kind::Arc, vec![0.0, 0.0, 6.0, 8.0, 3.0, 0.0, 90.0], 12.0),
    ] {
        let refs = ab(e_ref(0, WHOLE), e_ref(1, PointSelector::Center));
        let out = solve_sketch(&input(
            vec![point(0), ent(kind, 2)],
            params,
            vec![
                c_target(ConstraintKind::Fixed, 0, WHOLE),
                cons_v(ConstraintKind::PointDistance, refs, want),
            ],
        ));
        let x = &out.params_solved;
        assert!((x[2].hypot(x[3]) - want).abs() < 1e-6);
    }
}

#[test]
fn a_point_at_the_centre_still_finds_a_way_out() {
    // The distance has no direction there, so the row takes one.
    let refs = ab(e_ref(0, WHOLE), e_ref(1, WHOLE));
    let out = solve_sketch(&input(
        vec![point(0), ent(Kind::Circle, 2)],
        vec![0.0, 0.0, 0.0, 0.0, 5.0],
        vec![
            c_target(ConstraintKind::Fixed, 0, WHOLE),
            cons_v(ConstraintKind::Radius, vec![target(1, WHOLE)], 5.0),
            cons_v(ConstraintKind::PointDistance, refs, 2.0),
        ],
    ));
    let x = &out.params_solved;
    assert!((5.0 - x[2].hypot(x[3]) - 2.0).abs() < 1e-6, "{x:?}");
}

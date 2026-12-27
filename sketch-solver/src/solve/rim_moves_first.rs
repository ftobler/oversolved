//! A distance to a rim moves things before it resizes them: a radius nothing
//! else determines keeps its value whenever moving is enough.

use super::*;
use crate::constraints::{Constraint, ConstraintKind, PointSelector};
use crate::test_util::*;
use crate::{DragAnchor, Entity, Kind, Options};

const WHOLE: PointSelector = PointSelector::Absent;

/// A small seeded generator, so a scene is named by its seed alone.
struct Draw(u64);

impl Draw {
    fn within(&mut self, low: f64, high: f64) -> f64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        low + (high - low) * (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// A held first operand and a free curve at some gap from it.
struct Scene {
    entities: Vec<Entity>,
    params: Vec<f64>,
    sign: f64,
    gap: f64,
    /// Slot of the free curve's centre; its radius is two further.
    curve: usize,
    /// Where the rim is measured from, as an offset of the centre distance.
    radii: f64,
}

impl Scene {
    /// `None` when the drawn numbers leave no gap on the wanted side.
    fn draw(first: Kind, inside: bool, draw: &mut Draw) -> Option<Scene> {
        let r = draw.within(1.0, 8.0);
        let angle = draw.within(0.0, std::f64::consts::TAU);
        let (sin, cos) = angle.sin_cos();
        let distance = draw.within(0.0, 30.0);
        let own = draw.within(1.0, 8.0);
        let side = if draw.within(0.0, 1.0) < 0.5 {
            1.0
        } else {
            -1.0
        };
        let (held, centre, radii, gap, sign) = match first {
            Kind::Line => {
                // The curve stands off the line's middle, on either side of it.
                let line = vec![-5.0 * cos, -5.0 * sin, 5.0 * cos, 5.0 * sin];
                let centre = [-sin * side * distance, cos * side * distance];
                (line, centre, r, distance - r, side)
            }
            _ => {
                let own = if first == Kind::Circle { own } else { 0.0 };
                let held = [0.0, 0.0, own][..first.fixed_param_count()?].to_vec();
                let centre = [cos * distance, sin * distance];
                if inside {
                    let slack = (r - own).abs();
                    (held, centre, slack, slack - distance, -1.0)
                } else {
                    (held, centre, r + own, distance - r - own, 1.0)
                }
            }
        };
        if gap < 0.2 {
            return None;
        }
        let kind = if draw.within(0.0, 1.0) < 0.5 {
            Kind::Circle
        } else {
            Kind::Arc
        };
        let curve = held.len();
        let mut params = held;
        params.extend([centre[0], centre[1], r]);
        if kind == Kind::Arc {
            params.extend([20.0, 130.0]);
        }
        Some(Scene {
            entities: vec![ent(first, 0), ent(kind, curve)],
            params,
            sign,
            gap,
            curve,
            radii,
        })
    }

    fn kind(&self) -> ConstraintKind {
        if self.entities[0].kind == Kind::Line {
            ConstraintKind::LineDistance
        } else {
            ConstraintKind::PointDistance
        }
    }

    fn rim_row(&self, value: f64) -> Constraint {
        Constraint {
            sign: Some(self.sign),
            ..cons_v(self.kind(), ab(e_ref(0, WHOLE), e_ref(1, WHOLE)), value)
        }
    }

    /// The row that asks the same of the centre, or none if only another
    /// radius could answer it.
    fn centre_row(&self, value: f64) -> Option<Constraint> {
        let line = self.kind() == ConstraintKind::LineDistance;
        let to_centre = if line || self.sign > 0.0 {
            value + self.radii
        } else {
            self.radii - value
        };
        let held = if line { WHOLE } else { PointSelector::Center };
        let refs = ab(e_ref(0, held), e_ref(1, PointSelector::Center));
        (to_centre > 0.0).then(|| Constraint {
            sign: line.then_some(self.sign),
            ..cons_v(self.kind(), refs, to_centre)
        })
    }

    fn solve(&self, row: Constraint, dimensioned: bool) -> Output {
        let mut rows = vec![row, c_target(ConstraintKind::Fixed, 0, WHOLE)];
        if dimensioned {
            let radius = self.params[self.curve + 2];
            rows.push(cons_v(
                ConstraintKind::Radius,
                vec![target(1, WHOLE)],
                radius,
            ));
        }
        solve_sketch(&input(self.entities.clone(), self.params.clone(), rows))
    }
}

/// What one kind of pair does over many scenes.
#[derive(Default)]
struct Tally {
    scenes: usize,
    rim_failed: usize,
    centre_failed: usize,
    resized: usize,
    iters: u32,
}

fn tally(first: Kind, inside: bool, factor: f64, dimensioned: bool, want: usize) -> Tally {
    let mut draw = Draw(12345);
    let mut tally = Tally::default();
    while tally.scenes < want {
        let Some(scene) = Scene::draw(first, inside, &mut draw) else {
            continue;
        };
        let value = scene.gap * factor;
        let Some(centre) = scene.centre_row(value) else {
            continue;
        };
        tally.scenes += 1;
        let failed = |out: &Output| out.overall_status == Status::Overconstrained.to_u8();
        tally.centre_failed += usize::from(failed(&scene.solve(centre, dimensioned)));
        let out = scene.solve(scene.rim_row(value), dimensioned);
        tally.iters += out.diagnostics.iters;
        let radius = scene.curve + 2;
        if failed(&out) {
            tally.rim_failed += 1;
        } else if (out.params_solved[radius] - scene.params[radius]).abs() > 1e-6 {
            tally.resized += 1;
        }
    }
    tally
}

const PAIRS: [(Kind, bool); 5] = [
    (Kind::Point, false),
    (Kind::Point, true),
    (Kind::Line, false),
    (Kind::Circle, false),
    (Kind::Circle, true),
];
const FACTORS: [f64; 4] = [0.1, 0.5, 1.5, 3.0];

fn sweep(want: usize) -> Vec<String> {
    let mut wrong = Vec::new();
    for (first, inside) in PAIRS {
        for factor in FACTORS {
            for dimensioned in [false, true] {
                let t = tally(first, inside, factor, dimensioned, want);
                let line = format!(
                    "{first:?} inside {inside} x{factor} dimensioned {dimensioned}: \
                     {} scenes, rim failed {}, centre failed {}, resized {}, iters {}",
                    t.scenes, t.rim_failed, t.centre_failed, t.resized, t.iters
                );
                println!("{line}");
                if t.rim_failed > t.centre_failed || t.resized > 0 {
                    wrong.push(line);
                }
            }
        }
    }
    wrong
}

#[test]
fn a_rim_solves_as_often_as_a_centre_and_keeps_its_radius() {
    let wrong = sweep(12);
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// The same over many scenes: `cargo test -p sketch-solver wide_sweep -- --ignored --nocapture`.
#[test]
#[ignore = "a measurement, too slow for the gate"]
fn wide_sweep() {
    sweep(200);
}

/// A held point at the origin and a circle ten to its right, gap 7.
fn point_and_circle(more: Vec<Entity>, params: &[f64]) -> (Vec<Entity>, Vec<f64>) {
    let mut entities = vec![point(0), ent(Kind::Circle, 2)];
    entities.extend(more);
    let mut all = vec![0.0, 0.0, 10.0, 0.0, 3.0];
    all.extend(params);
    (entities, all)
}

fn rim(value: f64) -> Constraint {
    Constraint {
        sign: Some(1.0),
        ..cons_v(
            ConstraintKind::PointDistance,
            ab(e_ref(0, WHOLE), e_ref(1, WHOLE)),
            value,
        )
    }
}

fn hold(index: u32, point: PointSelector) -> Constraint {
    c_target(ConstraintKind::Fixed, index, point)
}

fn radius_of(index: u32, value: f64) -> Constraint {
    cons_v(ConstraintKind::Radius, vec![target(index, WHOLE)], value)
}

fn gap(x: &[f64]) -> f64 {
    (x[2] - x[0]).hypot(x[3] - x[1]) - x[4]
}

#[test]
fn a_radius_something_else_determines_ends_where_that_puts_it() {
    use ConstraintKind::{Coincident, EqualLength, Tangent};
    let centre = PointSelector::Center;
    let equal = cons(EqualLength, ab(e_ref(1, WHOLE), e_ref(2, WHOLE)));
    let tangent = cons(Tangent, ab(e_ref(2, WHOLE), e_ref(1, WHOLE)));
    let on_rim = cons(Coincident, ab(e_ref(2, WHOLE), e_ref(1, WHOLE)));
    let cases = [
        (
            "its own dimension",
            vec![],
            vec![],
            vec![radius_of(1, 5.0)],
            5.0,
        ),
        (
            "equal to a dimensioned circle",
            vec![ent(Kind::Circle, 5)],
            vec![0.0, 40.0, 3.0],
            vec![equal, radius_of(2, 4.5)],
            4.5,
        ),
        (
            "tangent to a held line, its centre on a held height",
            vec![line(5)],
            vec![-20.0, -4.0, 30.0, -4.0],
            vec![
                tangent,
                hold(2, WHOLE),
                cons_v(
                    ConstraintKind::PointDistanceY,
                    ab(e_ref(0, WHOLE), e_ref(1, centre)),
                    0.0,
                ),
            ],
            4.0,
        ),
        (
            "a held point on the rim beside a held centre",
            vec![point(5)],
            vec![10.0, 5.0],
            vec![on_rim, hold(2, WHOLE), hold(1, centre)],
            5.0,
        ),
    ];
    for (name, more, params, mut rows, want) in cases {
        let (entities, params) = point_and_circle(more, &params);
        // The last case leaves the measured point to answer the gap.
        let centre_held = rows.iter().any(|c| {
            matches!(c.kind(), Some(ConstraintKind::Fixed))
                && c.refs.iter().any(|(_, r)| *r == e_ref(1, centre))
        });
        if !centre_held {
            rows.push(hold(0, WHOLE));
        }
        rows.push(rim(6.0));
        let out = solve_sketch(&input(entities, params, rows));
        let x = &out.params_solved;
        assert_ne!(
            out.overall_status,
            Status::Overconstrained.to_u8(),
            "{name}: {x:?}"
        );
        assert!((x[4] - want).abs() < 1e-6, "{name}: radius {}", x[4]);
        assert!((gap(x) - 6.0).abs() < 1e-6, "{name}: gap {}", gap(x));
    }
}

/// A new radius on one circle of a chain is no reason to resize the next one.
#[test]
fn a_new_radius_moves_the_neighbours_and_leaves_their_size() {
    let (entities, params) = point_and_circle(vec![ent(Kind::Circle, 5)], &[10.0, 12.0, 2.0]);
    let between = Constraint {
        sign: Some(1.0),
        ..cons_v(
            ConstraintKind::PointDistance,
            ab(e_ref(1, WHOLE), e_ref(2, WHOLE)),
            7.0,
        )
    };
    let drags = [None, Some((2, 3))];
    for run in drags {
        let rows = vec![hold(0, WHOLE), rim(7.0), between.clone(), radius_of(1, 5.0)];
        let mut inp = input(entities.clone(), params.clone(), rows);
        if let Some((param_offset, param_count)) = run {
            inp.options.drag_mode = true;
            inp.options.drag_anchors = vec![DragAnchor {
                param_offset,
                param_count,
            }];
        }
        let out = solve_sketch(&inp);
        let x = &out.params_solved;
        assert_eq!(out.overall_status, Status::Underconstrained.to_u8());
        assert!((x[4] - 5.0).abs() < 1e-6, "{run:?} {x:?}");
        assert_eq!(x[7], 2.0, "{run:?} {x:?}");
        assert!((gap(x) - 7.0).abs() < 1e-3, "{run:?} {x:?}");
    }
}

/// Fixed P, then C1, C2 and C3 in a row, linked by gaps to their rims. C1 has a
/// held centre, so a new gap from P is its radius to answer, and only its.
#[test]
fn only_the_circle_that_must_resize_does() {
    use ConstraintKind::{EqualLength, PointDistance};
    let link = |a, b, value| Constraint {
        sign: Some(1.0),
        ..cons_v(PointDistance, ab(e_ref(a, WHOLE), e_ref(b, WHOLE)), value)
    };
    let circles = vec![ent(Kind::Circle, 5), ent(Kind::Circle, 8)];
    let (entities, params) = point_and_circle(circles, &[20.0, 0.0, 2.0, 20.0, 12.0, 4.0]);
    let chain = vec![
        hold(0, WHOLE),
        hold(1, PointSelector::Center),
        rim(5.0),
        link(1, 2, 5.0),
        link(2, 3, 6.0),
    ];
    let mut plate = chain.clone();
    // Two holes measured from one held plate edge, here the point P.
    plate[4] = link(0, 3, 19.0);
    let mut equal = chain.clone();
    // C3 has to follow C1 in size, C2 between them does not.
    equal.push(cons(EqualLength, ab(e_ref(1, WHOLE), e_ref(3, WHOLE))));
    let mut equal_params = params.clone();
    equal_params[10] = 3.0;
    for (name, params, rows, third) in [
        ("chain", params.clone(), chain, 4.0),
        ("plate", params, plate, 4.0),
        ("equal", equal_params, equal, 5.0),
    ] {
        for drag_mode in [false, true] {
            let mut inp = input(entities.clone(), params.clone(), rows.clone());
            inp.options.drag_mode = drag_mode;
            if drag_mode {
                // Any member of the component pulled, here C3 where it stands.
                inp.options.drag_anchors = vec![DragAnchor {
                    param_offset: 8,
                    param_count: 3,
                }];
            }
            let out = solve_sketch(&inp);
            let x = &out.params_solved;
            assert_eq!(
                out.overall_status,
                Status::Underconstrained.to_u8(),
                "{name}"
            );
            assert!((x[4] - 5.0).abs() < 1e-3, "{name} C1 {x:?}");
            assert_eq!(x[7], 2.0, "{name} C2 {x:?}");
            assert!((x[10] - third).abs() < 1e-3, "{name} C3 {x:?}");
        }
    }
}

#[test]
fn a_determined_radius_never_ends_at_or_under_zero() {
    for on_rim in [true, false] {
        assert_eq!(determined(on_rim, true, 60).1, 0);
    }
}

#[test]
fn a_gap_that_only_a_new_radius_can_answer_resizes() {
    let (entities, params) = point_and_circle(vec![], &[]);
    let rows = vec![hold(0, WHOLE), hold(1, PointSelector::Center), rim(4.0)];
    let out = solve_sketch(&input(entities, params, rows));
    assert_eq!(out.overall_status, Status::FullyConstrained.to_u8());
    assert!((out.params_solved[4] - 6.0).abs() < 1e-6);
}

#[test]
fn freedom_and_redundancy_are_those_of_the_free_radius() {
    let (entities, params) = point_and_circle(vec![], &[]);
    let free = solve_sketch(&input(
        entities.clone(),
        params.clone(),
        vec![hold(0, WHOLE), rim(12.0)],
    ));
    assert_eq!(free.params_solved[4], 3.0);
    assert_eq!(free.overall_status, Status::Underconstrained.to_u8());
    assert_eq!((free.diagnostics.rank, free.diagnostics.dof), (3, 2));
    assert_eq!(free.constraint_flags, [0, 0]);

    // The same radius dimensioned takes one of the two and repeats nothing.
    let rows = vec![hold(0, WHOLE), rim(12.0), radius_of(1, 3.0)];
    let sized = solve_sketch(&input(entities.clone(), params.clone(), rows));
    assert_eq!(sized.diagnostics.dof, 1);
    assert_eq!(sized.constraint_flags, [0, 0, 0]);

    // Two rows that disagree are both named; the held stage is not.
    let rows = vec![hold(0, WHOLE), rim(12.0), rim(8.0)];
    let torn = solve_sketch(&input(entities, params, rows));
    assert_eq!(torn.overall_status, Status::Overconstrained.to_u8());
    assert!(torn.constraint_miss[1] > 0.01 && torn.constraint_miss[2] > 0.01);
}

#[test]
fn a_failing_shape_elsewhere_does_not_resize_the_curve() {
    let (entities, params) = point_and_circle(vec![line(5)], &[0.0, 50.0, 10.0, 50.0]);
    let length = |v| cons_v(ConstraintKind::Length, vec![target(2, WHOLE)], v);
    let rows = vec![hold(0, WHOLE), rim(12.0), length(10.0), length(20.0)];
    let out = solve_sketch(&input(entities, params, rows));
    assert_eq!(out.overall_status, Status::Overconstrained.to_u8());
    assert_eq!(out.params_solved[4], 3.0);
    assert!((gap(&out.params_solved) - 12.0).abs() < 1e-6);
}

fn drag(params: &[f64], rows: Vec<Constraint>, (at, count): (u32, u32)) -> Output {
    let (entities, _) = point_and_circle(vec![], &[]);
    let mut inp = input(entities, params.to_vec(), rows);
    inp.options = Options {
        drag_mode: true,
        drag_anchors: vec![DragAnchor {
            param_offset: at,
            param_count: count,
        }],
        skip_status_pass: true,
    };
    solve_sketch(&inp)
}

#[test]
fn a_dragged_centre_or_point_keeps_the_radius() {
    // The circle is pulled round a held point, then the point with the circle free.
    let (_, start) = point_and_circle(vec![], &[]);
    for (rows, slot, run) in [
        (vec![hold(0, WHOLE), rim(7.0)], 2, (2, 3)),
        (vec![rim(7.0)], 0, (0, 2)),
        (vec![hold(1, PointSelector::Center), rim(7.0)], 0, (0, 2)),
    ] {
        for cursor in [[14.0, 6.0], [-3.0, 9.0], [40.0, -25.0]] {
            let mut params = start.clone();
            params[slot] = cursor[0];
            params[slot + 1] = cursor[1];
            let out = drag(&params, rows.clone(), run);
            let x = &out.params_solved;
            assert_eq!(out.overall_status, Status::Underconstrained.to_u8());
            assert!((x[4] - 3.0).abs() < 1e-9, "{cursor:?} radius {}", x[4]);
            assert!((gap(x) - 7.0).abs() < 1e-3, "{cursor:?} gap {}", gap(x));
        }
    }
}

#[test]
fn a_dragged_rim_resizes() {
    // The rim drag writes the new radius into the frame's seed.
    let rows = vec![hold(1, PointSelector::Center), rim(7.0)];
    let out = drag(&[0.0, 0.0, 10.0, 0.0, 5.0], rows, (2, 3));
    let x = &out.params_solved;
    assert!((x[4] - 5.0).abs() < 1e-6, "{x:?}");
    assert!((gap(x) - 7.0).abs() < 1e-3, "{x:?}");
}

/// Scenes whose radius other rows determine, built back from an answer: a held
/// line it touches and either a held point on its rim or a held height of its
/// centre, with the circle then drawn somewhere else. `to_rim` false measures
/// the same place to the centre, for comparison. Returns how many of `want` fail, and how many of those with a radius at or under zero.
fn determined(on_rim: bool, to_rim: bool, want: usize) -> (usize, usize) {
    let centre = PointSelector::Center;
    let mut draw = Draw(777);
    let (mut failed, mut collapsed, mut scenes) = (0, 0, 0);
    while scenes < want {
        let r = draw.within(1.0, 8.0);
        let (cx, cy) = (draw.within(-20.0, 20.0), draw.within(-20.0, 20.0));
        let value = cx.hypot(cy) - r;
        let (sin, cos) = draw.within(0.0, std::f64::consts::TAU).sin_cos();
        let (px, py) = (cx + r * cos, cy + r * sin);
        let turn = draw.within(0.0, std::f64::consts::TAU);
        let start = [
            cx + draw.within(-15.0, 15.0),
            cy + draw.within(-15.0, 15.0),
            draw.within(1.0, 8.0),
        ];
        if value < 0.2 || start[0].hypot(start[1]) - start[2] < 0.2 {
            continue;
        }
        scenes += 1;
        let mut params = vec![0.0, 0.0, start[0], start[1], start[2]];
        params.extend([
            px + 9.0 * sin,
            py - 9.0 * cos,
            px - 9.0 * sin,
            py + 9.0 * cos,
        ]);
        params.extend([cx + r * turn.cos(), cy + r * turn.sin()]);
        let mut rows = vec![
            hold(0, WHOLE),
            hold(2, WHOLE),
            hold(3, WHOLE),
            if to_rim {
                rim(value)
            } else {
                cons_v(
                    ConstraintKind::PointDistance,
                    ab(e_ref(0, WHOLE), e_ref(1, centre)),
                    value + r,
                )
            },
            cons(
                ConstraintKind::Tangent,
                ab(e_ref(2, WHOLE), e_ref(1, WHOLE)),
            ),
        ];
        rows.push(if on_rim {
            cons(
                ConstraintKind::Coincident,
                ab(e_ref(3, WHOLE), e_ref(1, WHOLE)),
            )
        } else {
            Constraint {
                sign: Some(cy.signum()),
                ..cons_v(
                    ConstraintKind::PointDistanceY,
                    ab(e_ref(0, WHOLE), e_ref(1, centre)),
                    cy.abs(),
                )
            }
        });
        let entities = vec![point(0), ent(Kind::Circle, 2), line(5), point(9)];
        let out = solve_sketch(&input(entities, params, rows));
        if out.overall_status == Status::Overconstrained.to_u8() {
            failed += 1;
            collapsed += usize::from(out.params_solved[4] <= 0.0);
        }
    }
    (failed, collapsed)
}

#[test]
#[ignore = "a measurement, too slow for the gate"]
fn wide_determined() {
    for on_rim in [true, false] {
        for to_rim in [true, false] {
            let (failed, collapsed) = determined(on_rim, to_rim, 300);
            println!(
                "determined, on rim {on_rim}, measured to the rim {to_rim}: \
                 300 scenes, failed {failed}, collapsed {collapsed}"
            );
        }
    }
}

//! What a Group's solve says, pinned while a Group was still one row set per
//! member, and the body form held to that row form on random groups.
//!
//! `Problem::new` still states a group as rows, which is what the tests here
//! compare against; no shipped path solves it that way.

use super::*;
use crate::constraints::{Constraint, ConstraintKind, PointSelector};
use crate::test_util::*;
use crate::{DragAnchor, Entity, Kind};

const WHOLE: PointSelector = PointSelector::Absent;
const START: PointSelector = PointSelector::Start;
const END: PointSelector = PointSelector::End;

const UNDER: u8 = 1;
const OVER: u8 = 2;

// ─── the pinned sketch: a triangle of three lines and one line outside ───

const PARAMS: [f64; 16] = [
    10.0, 5.0, 30.0, 8.0, 30.0, 8.0, 33.0, 28.0, 33.0, 28.0, 10.0, 5.0, 50.0, 0.0, 60.0, 4.0,
];

fn lines() -> Vec<Entity> {
    vec![line(0), line(4), line(8), line(12)]
}

fn group(members: &[(u32, PointSelector)]) -> Vec<Constraint> {
    lower_group(&lines(), &PARAMS, members)
}

fn whole(members: &[u32]) -> Vec<Constraint> {
    let members: Vec<_> = members.iter().map(|&i| (i, WHOLE)).collect();
    group(&members)
}

fn sketch(constraints: Vec<Constraint>) -> Input {
    input(lines(), PARAMS.to_vec(), constraints)
}

/// The triangle's group with `before` and `after` listed around it.
fn around(before: Vec<Constraint>, after: Vec<Constraint>) -> Input {
    let mut all = before;
    all.extend(whole(&[0, 1, 2]));
    all.extend(after);
    sketch(all)
}

fn at(index: u32, point: PointSelector, x: f64, y: f64) -> Constraint {
    let there = Ref::External { x, y };
    cons(ConstraintKind::Coincident, ab(e_ref(index, point), there))
}

fn horizontal(index: u32) -> Constraint {
    c_target(ConstraintKind::Horizontal, index, WHOLE)
}

fn fixed(index: u32) -> Constraint {
    c_target(ConstraintKind::Fixed, index, WHOLE)
}

fn length(index: u32, value: f64) -> Constraint {
    cons_v(ConstraintKind::Length, vec![target(index, WHOLE)], value)
}

/// The drawn length of line 1.
fn drawn_length() -> f64 {
    3.0_f64.hypot(20.0)
}

/// Line 1's end to the outside line's start.
fn distance_out(value: f64) -> Constraint {
    let refs = ab(e_ref(1, END), e_ref(3, START));
    cons_v(ConstraintKind::PointDistance, refs, value)
}

#[track_caller]
fn assert_verdict(name: &str, inp: &Input, status: u8, dof: u32, entities: &[u8], flags: &[u8]) {
    let out = solve_sketch(inp);
    assert_eq!(out.overall_status, status, "{name}: status");
    assert_eq!(out.diagnostics.dof, dof, "{name}: dof");
    assert_eq!(out.entity_status, entities, "{name}: entity status");
    assert_eq!(out.constraint_flags, flags, "{name}: flags");
}

#[test]
fn a_group_and_its_outer_constraints_keep_their_verdicts() {
    let origin = || at(0, START, 0.0, 0.0);
    let held = [0, 0, 0, 1];
    let free = [1; 4];
    let after = |post| around(vec![], post);
    let before = |pre| around(pre, vec![]);
    assert_verdict("alone", &after(vec![]), UNDER, 7, &free, &[0; 3]);
    assert_verdict(
        "point held",
        &after(vec![origin()]),
        UNDER,
        5,
        &free,
        &[0; 4],
    );
    let level = after(vec![horizontal(0)]);
    assert_verdict("levelled", &level, UNDER, 6, &free, &[0; 4]);
    let both = after(vec![origin(), horizontal(0)]);
    assert_verdict("held and levelled", &both, UNDER, 4, &held, &[0; 5]);
    let twice = after(vec![origin(), horizontal(0), horizontal(0)]);
    assert_verdict(
        "levelled twice",
        &twice,
        UNDER,
        4,
        &held,
        &[0, 0, 0, 0, 0, 1],
    );
    let out = after(vec![distance_out(20.0)]);
    assert_verdict("distance out", &out, UNDER, 6, &free, &[0; 4]);
    assert_verdict("fixed", &after(vec![fixed(1)]), UNDER, 4, &held, &[0; 4]);
    let early = before(vec![fixed(1)]);
    assert_verdict("fixed first", &early, UNDER, 4, &held, &[0; 4]);
    let two = before(vec![fixed(0), fixed(1)]);
    assert_verdict("two fixed first", &two, UNDER, 4, &held, &[0, 0, 1, 1, 0]);
    let all = before(vec![fixed(0), fixed(1), fixed(2)]);
    assert_verdict(
        "all fixed first",
        &all,
        UNDER,
        4,
        &held,
        &[0, 0, 0, 1, 1, 1],
    );
    let mut pinned = after(vec![]);
    pinned.pinned_mask = vec![0xF0];
    assert_verdict("pinned", &pinned, UNDER, 4, &held, &[0; 3]);
}

#[test]
fn a_dimension_inside_a_group_is_redundant_or_a_conflict_that_names_it() {
    let agrees = || length(1, drawn_length());
    let free = [1; 4];
    let after = around(vec![], vec![agrees()]);
    assert_verdict("agrees, after", &after, UNDER, 7, &free, &[0, 0, 0, 1]);
    // Listed first, the dimension covers one direction of the member's four
    // rows, so neither is implied by what came before it.
    let before = around(vec![agrees()], vec![]);
    assert_verdict("agrees, before", &before, UNDER, 7, &free, &[0; 4]);

    let wrong = || length(1, drawn_length() + 5.0);
    for (name, inp, dimension, member) in [
        ("after", around(vec![], vec![wrong()]), 3, 1),
        ("before", around(vec![wrong()], vec![]), 0, 2),
    ] {
        // The outside line has no part in the conflict and keeps its own status.
        assert_verdict(name, &inp, OVER, 7, &[OVER, OVER, OVER, UNDER], &[0; 4]);
        let miss = solve_sketch(&inp).constraint_miss;
        for (wire, &m) in miss.iter().enumerate() {
            let named = wire == dimension || wire == member;
            assert_eq!(m > 0.0, named, "{name}: wire {wire} misses {m}");
        }
        // The host names what covers most of the miss: both sides must show.
        let ratio = miss[dimension] / miss[member];
        assert!((0.5..2.0).contains(&ratio), "{name}: {miss:?}");
    }
}

#[test]
fn a_conflict_outside_a_group_does_not_blame_it() {
    let pair = vec![distance_out(20.0), distance_out(25.0)];
    let inp = around(vec![fixed(3)], pair);
    let out = solve_sketch(&inp);
    assert_eq!(out.overall_status, OVER);
    assert_eq!(out.diagnostics.dof, 2);
    assert!(out.constraint_miss[..4].iter().all(|&m| m < 1e-9));
    assert!(out.constraint_miss[4..].iter().all(|&m| m > 1e-2));
}

#[test]
fn overlapping_groups_and_point_members_keep_their_verdicts() {
    let join = |a: Vec<Constraint>, b| sketch(a.into_iter().chain(b).collect());
    let free = [1; 4];
    let shared = join(whole(&[0, 1, 2]), whole(&[1, 3]));
    assert_verdict("one shared", &shared, UNDER, 3, &free, &[0; 5]);
    let shared = join(whole(&[0, 1, 2]), whole(&[0, 1, 3]));
    assert_verdict("two shared", &shared, UNDER, 3, &free, &[0, 0, 0, 0, 1, 0]);
    let same = join(whole(&[0, 1, 2]), whole(&[0, 1, 2]));
    assert_verdict(
        "the same twice",
        &same,
        UNDER,
        7,
        &free,
        &[0, 0, 0, 1, 1, 1],
    );

    let member = sketch(group(&[(0, WHOLE), (1, WHOLE), (3, START)]));
    assert_verdict("point member", &member, UNDER, 9, &free, &[0; 3]);
    let anchor = sketch(group(&[(3, START), (0, WHOLE), (1, WHOLE)]));
    assert_verdict("point anchor", &anchor, UNDER, 9, &free, &[0; 3]);
    let points = sketch(group(&[(3, START), (0, END)]));
    assert_verdict("only points", &points, UNDER, 15, &free, &[0; 2]);
}

#[test]
fn concentric_members_turn_on_an_angle_or_not_at_all() {
    let members = [(0, WHOLE), (1, WHOLE)];
    let arcs = vec![ent(Kind::Arc, 0), ent(Kind::Arc, 5)];
    let params = vec![5.0, 5.0, 3.0, 10.0, 100.0, 5.0, 5.0, 7.0, 30.0, 80.0];
    let rows = lower_group(&arcs, &params, &members);
    let alone = input(arcs.clone(), params.clone(), rows.clone());
    assert_verdict("arcs", &alone, UNDER, 3, &[1, 1], &[0; 2]);

    let mut held = rows;
    held.push(at(1, START, 30.0, 30.0));
    let inp = input(arcs, params, held);
    assert_verdict("arcs, one end held", &inp, UNDER, 1, &[1, 1], &[0; 3]);
    let x = solve_sketch(&inp).params_solved;
    let turned = x[3] - 10.0;
    assert!(
        turned.abs() > 0.1,
        "the arcs turn to reach the point: {x:?}"
    );
    for (slot, from) in [(4, 100.0), (8, 30.0), (9, 80.0)] {
        assert!((x[slot] - from - turned).abs() < 1e-9, "one turn: {x:?}");
    }

    let circles = vec![ent(Kind::Circle, 0), ent(Kind::Circle, 3)];
    let params = vec![5.0, 5.0, 3.0, 5.0, 5.0, 7.0];
    let rows = lower_group(&circles, &params, &members);
    let inp = input(circles, params, rows);
    assert_verdict("circles", &inp, UNDER, 2, &[1, 1], &[0; 2]);
}

#[test]
fn an_extreme_dimension_on_a_grouped_arc_turns_the_group_like_its_rows() {
    // The distance from the arc's start to its centre equals the radius, which
    // is the extreme of that distance: the solver moves the arc's seed angle
    // there before it iterates, and the body has to take that seed.
    let entities = vec![ent(Kind::Arc, 0), line(5)];
    let params = vec![0.0, 0.0, 5.0, 0.044, 90.0, 20.0, 3.0, 30.0, 9.0];
    let mut all = lower_group(&entities, &params, &[(0, WHOLE), (1, WHOLE)]);
    let radius = vec![target(0, WHOLE)];
    all.push(cons_v(ConstraintKind::Radius, radius, 5.0));
    let refs = ab(e_ref(0, PointSelector::Center), e_ref(0, START));
    let out = ConstraintKind::PointDistanceX;
    all.push(cons_vs(out, refs, 5.0, 1.0));
    let inp = input(entities, params, all);
    let body = solve_sketch(&inp);
    let rows = solve_cold(&inp, &Problem::new(&inp));
    assert_eq!(body.overall_status, rows.overall_status);
    assert_eq!(body.diagnostics.dof, rows.diagnostics.dof);
    assert_eq!(body.constraint_flags, rows.constraint_flags);
    let x = body.params_solved;
    assert!(x[3].abs() < 1e-6, "the arc starts at its extreme: {x:?}");
    assert!(
        (x[4] - x[3] - 89.956).abs() < 1e-9,
        "its sweep holds: {x:?}"
    );
}

// ─── where a partly constrained group lands ───

/// The sum of the squared moves of every param: what the seed anchor minimises
/// over the solution set.
fn moved(inp: &Input, x: &[f64]) -> f64 {
    let from = &inp.params_initial;
    x.iter().zip(from).map(|(a, b)| (a - b).powi(2)).sum()
}

#[test]
fn a_partly_constrained_group_lands_where_its_rows_did() {
    // The row form's own answers. It crept toward the anchor's optimum and
    // stopped a few thousandths short on the levelled line.
    let cases = [
        (
            at(0, START, 0.0, 0.0),
            1e-4,
            [0.0, 0.0, 20.061658, 2.555361, 23.504819, 22.483849],
        ),
        (
            at(1, END, -40.0, 90.0),
            1e-4,
            [-28.978475, 59.397288, -23.17954, 78.771816, -40.0, 90.0],
        ),
        (
            horizontal(0),
            5e-3,
            [
                8.875167, 7.218749, 29.098915, 7.218749, 35.032533, 26.552455,
            ],
        ),
        (
            horizontal(1),
            5e-3,
            [
                13.635429, 26.555591, 19.569047, 7.221885, 39.792796, 7.221885,
            ],
        ),
    ];
    for (constraint, tol, corners) in cases {
        let x = solve_sketch(&around(vec![], vec![constraint])).params_solved;
        let [a, b, c] = [&corners[0..2], &corners[2..4], &corners[4..6]];
        let want = [a, b, b, c, c, a].concat();
        for (got, want) in x.iter().zip(&want) {
            assert!((got - want).abs() < tol, "{x:?} is not {corners:?}");
        }
        assert_eq!(x[12..], PARAMS[12..], "the outside line is not linked");
    }
}

#[test]
fn a_dimension_out_of_a_group_lands_at_the_least_move() {
    // Here the row form ran out of iterations with 127.0 of squared moves. The
    // least possible for this distance is 120.4566 (minimised by hand over the
    // three ways the body moves).
    let inp = around(vec![], vec![distance_out(20.0)]);
    let rows = moved(&inp, &solve_cold(&inp, &Problem::new(&inp)).params_solved);
    let body = moved(&inp, &solve_sketch(&inp).params_solved);
    assert!(body < rows, "body moves {body}, rows {rows}");
    assert!((body - 120.4566).abs() < 1e-3, "{body}");
}

#[test]
fn a_dragged_group_member_carries_the_group() {
    // The host seeds a drag frame with the dragged params moved and the drawn
    // geometry as the reference.
    let mut inp = around(vec![], vec![]);
    inp.params_reference = PARAMS.to_vec();
    inp.params_initial[2] += 6.0;
    inp.params_initial[3] += 2.0;
    inp.options.drag_mode = true;
    inp.options.drag_anchors = vec![DragAnchor {
        param_offset: 2,
        param_count: 2,
    }];
    let out = solve_sketch(&inp);
    assert_eq!(out.overall_status, UNDER);
    let x = out.params_solved;
    assert_eq!(x.len(), PARAMS.len());
    let gap = |x: &[f64], i: usize, j: usize| (x[i] - x[j]).hypot(x[i + 1] - x[j + 1]);
    for (i, j) in [(0, 2), (4, 6), (8, 10), (2, 6), (0, 6)] {
        let (got, want) = (gap(&x, i, j), gap(&PARAMS, i, j));
        assert!((got - want).abs() < 1e-9, "{i} to {j}: {got}, not {want}");
    }
    assert!(
        gap(&x, 2, 0) > 0.0 && (x[2] - 30.0) > 1.0,
        "it follows: {x:?}"
    );
    assert_eq!(x[12..], PARAMS[12..], "the outside line stays");
}

/// Drag frames of circles about one centre grouped with a line's start: `held`
/// is what the pointer moves, one circle's centre or that lone point.
fn concentric_drag(circles: usize, centre: [f64; 2], tip: [f64; 2], held: Held, by: [f64; 2]) {
    let mut entities: Vec<Entity> = (0..circles).map(|k| ent(Kind::Circle, 3 * k)).collect();
    let mut params: Vec<f64> = (0..circles)
        .flat_map(|k| [centre[0], centre[1], 4.0 + 3.0 * k as f64])
        .collect();
    let end = params.len();
    entities.push(line(end));
    params.extend([tip[0], tip[1], tip[0] + 15.0, tip[1] + 9.0]);
    let mut members: Vec<_> = (0..circles as u32).map(|k| (k, WHOLE)).collect();
    members.push((circles as u32, START));
    let rows = lower_group(&entities, &params, &members);
    let mut inp = input(entities, params.clone(), rows);
    inp.params_reference = params.clone();
    let (at, run) = match held {
        Held::Circle => (0, 3),
        Held::Point => (end, 2),
    };
    inp.params_initial[at] += by[0];
    inp.params_initial[at + 1] += by[1];
    inp.options.drag_mode = true;
    inp.options.drag_anchors = vec![DragAnchor {
        param_offset: at as u32,
        param_count: run,
    }];
    let name = format!("{circles} circles at {centre:?}, {tip:?}, {held:?} by {by:?}");
    let out = solve_sketch(&inp);
    let miss = out.diagnostics.residual_norm;
    assert_eq!(out.overall_status, UNDER, "{name}: miss {miss}");
    let x = out.params_solved;
    let gap = |x: &[f64]| (x[end] - x[0]).hypot(x[end + 1] - x[1]);
    let (got, want) = (gap(&x), gap(&params));
    assert!((got - want).abs() < 1e-6, "{name}: {got}, not {want}");
}

#[derive(Debug, Clone, Copy)]
enum Held {
    Circle,
    Point,
}

#[test]
fn concentric_circles_and_a_point_follow_a_drag_away_from_the_origin() {
    // Members on one centre feel no turn, and away from the origin that centre
    // rounds: what is left of their distance from it is not a lever.
    let (centre, tip) = ([35.487, 15.183], [75.289, -8.332]);
    concentric_drag(1, centre, tip, Held::Circle, [-1.03, 1.54]);
    let mut dice = Dice(0x5EED);
    for frame in 0..120 {
        let centre = [dice.between(20.0, 60.0), dice.between(15.0, 55.0)];
        let tip = [
            centre[0] + dice.between(20.0, 60.0),
            centre[1] + dice.between(-30.0, 30.0),
        ];
        let by = [dice.between(-2.0, 2.0), dice.between(-2.0, 2.0)];
        let held = [Held::Circle, Held::Point][frame % 2];
        concentric_drag([1, 3, 5][frame % 3], centre, tip, held, by);
    }
}

// ─── the body against the rows ───

/// A small deterministic generator, so a failing seed names one sketch.
struct Dice(u64);

impl Dice {
    fn roll(&mut self) -> u64 {
        // xorshift64*
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 16
    }

    fn below(&mut self, n: usize) -> usize {
        (self.roll() % n as u64) as usize
    }

    fn between(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * (self.roll() % 100_000) as f64 / 100_000.0
    }
}

/// A random group of two to five members, a free line, and up to three more
/// constraints around the group.
fn random_group(seed: u64) -> Input {
    let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let kinds = [
        Kind::Line,
        Kind::Arc,
        Kind::Circle,
        Kind::Spline,
        Kind::Ellipse,
    ];
    let count = 2 + dice.below(4);
    let mut entities = Vec::new();
    let mut params: Vec<f64> = Vec::new();
    for k in 0..=count {
        // The last one is the line outside the group.
        let kind = if k == count {
            Kind::Line
        } else {
            kinds[dice.below(kinds.len())]
        };
        entities.push(ent(kind, params.len()));
        let pairs = match kind {
            Kind::Line => 2,
            Kind::Spline => 4,
            _ => 1,
        };
        params.extend((0..2 * pairs).map(|_| dice.between(-40.0, 40.0)));
        match kind {
            Kind::Circle => params.push(dice.between(2.0, 9.0)),
            Kind::Arc => {
                let from = dice.between(0.0, 300.0);
                params.extend([dice.between(2.0, 9.0), from, from + 70.0]);
            }
            Kind::Ellipse => params.extend([
                dice.between(6.0, 9.0),
                dice.between(2.0, 5.0),
                dice.between(0.0, 90.0),
            ]),
            _ => {}
        }
    }
    let members: Vec<_> = (0..count as u32).map(|i| (i, WHOLE)).collect();
    let mut constraints = lower_group(&entities, &params, &members);
    for _ in 0..dice.below(4) {
        let index = dice.below(count) as u32;
        let e = &entities[index as usize];
        let first = match e.kind {
            Kind::Line | Kind::Spline => START,
            _ => PointSelector::Center,
        };
        let more = match dice.below(6) {
            0 => at(
                index,
                first,
                dice.between(-40.0, 40.0),
                dice.between(-40.0, 40.0),
            ),
            1 => fixed(index),
            2 if e.kind == Kind::Line => horizontal(index),
            3 if e.kind == Kind::Line => {
                let p = &params[e.param_offset..];
                let drawn = (p[2] - p[0]).hypot(p[3] - p[1]);
                length(index, drawn + [0.0, 4.0][dice.below(2)])
            }
            4 => {
                let refs = ab(e_ref(index, first), e_ref(count as u32, START));
                cons_v(ConstraintKind::PointDistance, refs, dice.between(5.0, 30.0))
            }
            _ => c_target(ConstraintKind::Vertical, count as u32, WHOLE),
        };
        if dice.below(3) == 0 {
            constraints.insert(0, more);
        } else {
            constraints.push(more);
        }
    }
    input(entities, params, constraints)
}

#[test]
fn a_body_is_never_worse_than_its_rows_on_random_groups() {
    let (mut settled, mut conflicts) = (0, 0);
    for seed in 0..200 {
        let inp = random_group(seed);
        let body = solve_sketch(&inp);
        let rows = solve_cold(&inp, &Problem::new(&inp));
        if body.overall_status == OVER {
            // The rank is not compared: it is read at the least-squares point,
            // which the rows usually stop short of.
            conflicts += 1;
            assert_eq!(rows.overall_status, OVER, "seed {seed}: only the body");
            assert_eq!(body.entity_status, rows.entity_status, "seed {seed}");
            continue;
        }
        if rows.overall_status == OVER {
            // The rows run out of iterations on sketches that have a solution;
            // reaching it is all there is to ask of the body.
            continue;
        }
        assert_eq!(body.diagnostics.dof, rows.diagnostics.dof, "seed {seed}");
        assert_eq!(body.entity_status, rows.entity_status, "seed {seed}");
        assert_eq!(body.constraint_flags, rows.constraint_flags, "seed {seed}");
        // A settled entity is where its rows put it, or at a nearer one of
        // several answers (a line that may point either way).
        let nearer = moved(&inp, &body.params_solved) < moved(&inp, &rows.params_solved);
        for (e, _) in inp
            .entities
            .iter()
            .zip(&body.entity_status)
            .filter(|(_, &status)| status == 0)
        {
            settled += 1;
            for i in e.param_offset..e.param_offset + e.param_count {
                let (a, b) = (body.params_solved[i], rows.params_solved[i]);
                let same = (a - b).abs() < 1e-6;
                assert!(same || nearer, "seed {seed} param {i}: {a} and {b}");
            }
        }
    }
    // The sweep must reach both outcomes to say anything.
    assert!(settled > 20 && conflicts > 10, "{settled} {conflicts}");
}

#[test]
fn the_jacobian_of_a_body_matches_finite_differences() {
    for seed in 0..60 {
        let inp = random_group(seed);
        let problem = Problem::with_bodies(&inp, &|_| 1.0);
        let part = Part::whole(&problem);
        let start = problem.extended_seed(&|_| 1.0);
        let space = Space::new(&problem, std::slice::from_ref(&part), start);
        let system = space.system(&part);
        // Off the seed, where the body has turned.
        let q: Vec<f64> = system.seed().iter().map(|v| v + 3.7).collect();
        let jac = system.jacobians(&q).remove(0);
        for col in 0..q.len() {
            let step = |by: f64| {
                let mut at = q.clone();
                at[col] += by;
                system.residuals(&at)
            };
            for (row, (up, down)) in step(1e-5).iter().zip(step(-1e-5)).enumerate() {
                let (want, got) = ((up - down) / 2e-5, jac[(row, col)]);
                assert!(
                    (got - want).abs() < 1e-6,
                    "seed {seed} at {row}, {col}: {got}, not {want}"
                );
            }
        }
    }
}

// ─── independent parts ───

/// Two to four separate closed chains and a free line, each chain drawn right
/// and then given a length or an angle it does not have. Their constraints are
/// interleaved, as a sketch edited over time has them.
fn random_shapes(seed: u64) -> (Vec<Entity>, Vec<f64>, Vec<Constraint>) {
    let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut entities = Vec::new();
    let mut params: Vec<f64> = Vec::new();
    let mut constraints = Vec::new();
    for shape in 0..2 + dice.below(3) {
        let first = entities.len() as u32;
        let sides = 3 + dice.below(3);
        let centre = [
            150.0 * (shape % 2) as f64 + 20.0,
            150.0 * (shape / 2) as f64,
        ];
        let corners: Vec<[f64; 2]> = (0..sides)
            .map(|k| {
                let turn = std::f64::consts::TAU * k as f64 / sides as f64;
                let (sin, cos) = (turn + dice.between(-0.3, 0.3)).sin_cos();
                let radius = dice.between(8.0, 40.0);
                [centre[0] + radius * cos, centre[1] + radius * sin]
            })
            .collect();
        for k in 0..sides {
            let (p, q) = (corners[k], corners[(k + 1) % sides]);
            entities.push(line(params.len()));
            params.extend([p[0], p[1], q[0], q[1]]);
            let next = first + ((k + 1) % sides) as u32;
            let joint = ab(e_ref(first + k as u32, END), e_ref(next, START));
            constraints.push(cons(ConstraintKind::Coincident, joint));
        }
        let (p, q) = (corners[0], corners[1]);
        let drawn = (q[0] - p[0]).hypot(q[1] - p[1]);
        constraints.push(length(first, drawn * dice.between(0.7, 1.4)));
        let pair = ab(e_ref(first, WHOLE), e_ref(first + 1, WHOLE));
        match dice.below(4) {
            0 => constraints.push(cons(ConstraintKind::Normal, pair)),
            1 => constraints.push(cons(ConstraintKind::EqualLength, pair)),
            2 => constraints.push(horizontal(first)),
            _ => {}
        }
    }
    entities.push(line(params.len()));
    params.extend([300.0, 300.0, 340.0, 310.0]);
    for k in (1..constraints.len()).rev() {
        constraints.swap(k, dice.below(k + 1));
    }
    (entities, params, constraints)
}

/// Where the undivided row form lands, and whether that reads as solved. This is
/// what every sketch went through before its matrices were split.
fn undivided(inp: &Input) -> (Vec<f64>, bool) {
    let problem = Problem::new(inp);
    let whole = Part::whole(&problem);
    let space = Space::new(&problem, std::slice::from_ref(&whole), problem.x0.clone());
    let solved = solve_system(&space.system(&whole), 0.0);
    let solid = satisfied(solved.residual_norm, problem.scale());
    (space.candidate(), solid)
}

/// The largest move between two landings over the first `n` params.
fn apart(a: &[f64], b: &[f64], n: usize) -> f64 {
    let gaps = a.iter().zip(b).take(n).map(|(a, b)| (a - b).abs());
    gaps.fold(0.0, f64::max)
}

#[test]
fn separate_shapes_land_where_the_undivided_sketch_does() {
    for seed in 0..40 {
        let (entities, params, constraints) = random_shapes(seed);
        let n = params.len();
        let inp = input(entities, params, constraints);
        let problem = Problem::with_bodies(&inp, &|_| 1.0);
        let shapes = split(&problem)
            .iter()
            .filter(|p| !p.rows.is_empty())
            .count();
        assert!(shapes > 1, "seed {seed}: one shape only");
        let (want, solid) = undivided(&inp);
        let out = solve_sketch(&inp);
        assert_eq!(out.overall_status != OVER, solid, "seed {seed}: verdict");
        let off = apart(&out.params_solved, &want, n);
        assert!(off < 1e-9, "seed {seed}: {off} apart");
    }
}

#[test]
fn a_group_at_rest_leaves_the_shapes_beside_it_where_they_landed() {
    for seed in 0..20 {
        let (mut entities, mut params, mut constraints) = random_shapes(seed);
        let n = params.len();
        let first = entities.len() as u32;
        for at in [[400.0, 0.0, 440.0, 10.0], [440.0, 10.0, 430.0, 50.0]] {
            entities.push(line(params.len()));
            params.extend(at);
        }
        let members = [(first, WHOLE), (first + 1, WHOLE)];
        constraints.extend(lower_group(&entities, &params, &members));
        let inp = input(entities, params, constraints);
        let (want, solid) = undivided(&inp);
        let out = solve_sketch(&inp);
        assert_eq!(out.overall_status != OVER, solid, "seed {seed}: verdict");
        let off = apart(&out.params_solved, &want, n);
        assert!(off < 1e-9, "seed {seed}: {off} apart");
    }
}

/// A line and a circle, `shape` constrained, beside a Group of two lines that a
/// coincident pulls to a new place.
fn beside_a_moved_group(dice: &mut Dice, shape: Vec<Constraint>) -> Input {
    let mut entities = vec![line(0), ent(Kind::Circle, 4)];
    let mut params: Vec<f64> = (0..6).map(|_| dice.between(-40.0, 40.0)).collect();
    params.push(dice.between(2.0, 9.0));
    for at in [[100.0, 0.0, 140.0, 10.0], [140.0, 10.0, 130.0, 50.0]] {
        entities.push(line(params.len()));
        params.extend(at);
    }
    let mut constraints = shape;
    constraints.extend(lower_group(&entities, &params, &[(2, WHOLE), (3, WHOLE)]));
    let (x, y) = (dice.between(80.0, 120.0), dice.between(-20.0, 20.0));
    constraints.push(at(2, START, x, y));
    input(entities, params, constraints)
}

#[test]
fn a_solvable_shape_beside_a_moved_group_is_solved() {
    let mut dice = Dice(0xB0D1E5);
    for case in 0..400 {
        let away = ab(e_ref(0, START), e_ref(1, PointSelector::Center));
        // Any length and any distance can be met together.
        let shape = vec![
            length(0, dice.between(5.0, 60.0)),
            cons_v(ConstraintKind::PointDistance, away, dice.between(5.0, 60.0)),
        ];
        let inp = beside_a_moved_group(&mut dice, shape);
        let out = solve_sketch(&inp);
        let miss = out.diagnostics.residual_norm;
        assert_ne!(out.overall_status, OVER, "case {case}: miss {miss}");
    }
}

#[test]
fn a_conflict_beside_a_moved_group_names_what_it_names_alone() {
    let mut dice = Dice(0xC0F1);
    for case in 0..40 {
        let shape = || vec![fixed(0), length(0, 200.0)];
        let mut inp = beside_a_moved_group(&mut dice, shape());
        let beside = solve_sketch(&inp);
        inp.constraints = shape();
        let alone = solve_sketch(&inp);
        assert_eq!((beside.overall_status, alone.overall_status), (OVER, OVER));
        let named = |out: &Output| -> Vec<usize> {
            let misses = out.constraint_miss.iter().enumerate();
            misses.filter(|(_, m)| **m > 1e-6).map(|(i, _)| i).collect()
        };
        assert_eq!(named(&beside), named(&alone), "case {case}");
        assert_eq!(named(&beside), [0, 1], "case {case}");
        assert_eq!(beside.entity_status[..2], alone.entity_status[..2]);
    }
}

#[test]
fn a_conflict_in_one_shape_leaves_the_other_shapes_status_alone() {
    let mut constraints = vec![fixed(0), length(0, 40.0)];
    constraints.push(fixed(3));
    let out = solve_sketch(&sketch(constraints));
    assert_eq!(out.overall_status, OVER);
    assert_eq!(out.entity_status, [OVER, UNDER, UNDER, 0]);
    assert!(out.constraint_miss[0] > 0.0 && out.constraint_miss[1] > 0.0);
    assert_eq!(out.constraint_miss[2], 0.0);
}

#[test]
fn a_constraint_without_an_unknown_is_still_judged() {
    let points = |x| {
        ab(
            Ref::External { x: 0.0, y: 0.0 },
            Ref::External { x, y: 0.0 },
        )
    };
    let wrong = cons(ConstraintKind::Coincident, points(3.0));
    assert_eq!(solve_sketch(&sketch(vec![wrong])).overall_status, OVER);
    let right = cons(ConstraintKind::Coincident, points(0.0));
    assert_eq!(solve_sketch(&sketch(vec![right])).overall_status, UNDER);
}

// ─── size, on counts ───

/// `n` separate short lines.
fn many_lines(n: usize) -> (Vec<Entity>, Vec<f64>) {
    let params = (0..n)
        .flat_map(|k| {
            let (x, y) = ((k % 50) as f64 * 4.0, (k / 50) as f64 * 4.0);
            [x, y, x + 3.0, y + 1.0]
        })
        .collect();
    ((0..n).map(|k| line(4 * k)).collect(), params)
}

#[test]
fn a_group_of_2500_lines_is_three_unknowns_and_no_row() {
    let (entities, params) = many_lines(2500);
    let members: Vec<_> = (0..2500).map(|i| (i, WHOLE)).collect();
    let rows = lower_group(&entities, &params, &members);
    let inp = input(entities, params, rows);
    let problem = Problem::with_bodies(&inp, &|_| 1.0);
    let parts = split(&problem);
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].unknowns.len(), 3);
    assert!(parts[0].rows.constraints.is_empty());
    let out = solve_sketch(&inp);
    assert_eq!((out.diagnostics.dof, out.diagnostics.iters), (3, 0));
    assert!(out.entity_status.iter().all(|&s| s == UNDER));
    assert!(out.constraint_flags.iter().all(|&f| f == 0));
    assert_eq!(out.params_solved, inp.params_initial);
}

#[test]
fn free_lines_never_reach_a_matrix() {
    let (entities, params) = many_lines(2500);
    let inp = input(entities, params, vec![]);
    let problem = Problem::with_bodies(&inp, &|_| 1.0);
    let parts = split(&problem);
    assert_eq!(parts.len(), 2500);
    let space = Space::new(&problem, &parts, problem.x0.clone());
    assert!(solve_parts(&space, &parts).is_empty());
    assert!(parts
        .iter()
        .all(|part| Reading::of(&space, part).jacobian.is_none()));
    let out = solve_sketch(&inp);
    assert_eq!((out.diagnostics.dof, out.diagnostics.iters), (10_000, 0));
    assert!(out.entity_status.iter().all(|&s| s == UNDER));
    assert!(out.vertex_freedom.iter().all(|&f| f == 0.0));
}

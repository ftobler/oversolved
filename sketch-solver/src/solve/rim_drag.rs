//! Drags beside a distance to a rim: pulling the rim, or a point held on it,
//! resizes the curve, and pulling anything else does not. Every frame writes the
//! pull into the seed the way the app does (`solveSketchDrag`).

use super::*;
use crate::constraints::{Constraint, ConstraintKind, PointSelector};
use crate::test_util::*;
use crate::{DragAnchor, Entity, Kind, Options};

const WHOLE: PointSelector = PointSelector::Absent;
const CENTER: PointSelector = PointSelector::Center;
const START: PointSelector = PointSelector::Start;
const END: PointSelector = PointSelector::End;

struct Scene {
    entities: Vec<Entity>,
    drawn: Vec<f64>,
    rows: Vec<Constraint>,
    /// The entity the cursor pulls; every drag anchors the whole of it.
    pulled: usize,
}

impl Scene {
    fn frame(&self, seed: Vec<f64>) -> Output {
        let block = &self.entities[self.pulled];
        let mut inp = input(self.entities.clone(), seed, self.rows.clone());
        inp.params_reference = self.drawn.clone();
        inp.options = Options {
            drag_mode: true,
            drag_anchors: vec![DragAnchor {
                param_offset: block.param_offset as u32,
                param_count: block.param_count as u32,
            }],
            skip_status_pass: true,
        };
        solve_sketch(&inp)
    }

    /// The solved params of every frame, each seeded from the one before.
    fn pull(&self, cursors: &[[f64; 2]], write: impl Fn(&mut [f64], [f64; 2])) -> Vec<Vec<f64>> {
        let mut last = self.drawn.clone();
        let mut frames = Vec::new();
        for &cursor in cursors {
            let mut seed = last.clone();
            write(&mut seed, cursor);
            let out = self.frame(seed);
            assert_eq!(out.overall_status, Status::Underconstrained.to_u8());
            last = out.params_solved;
            frames.push(last.clone());
        }
        frames
    }
}

fn pair(x: &mut [f64], at: usize, to: [f64; 2]) {
    x[at] = to[0];
    x[at + 1] = to[1];
}

/// What the app writes for an arc end: the radius and the angle that put the end
/// under the cursor, from the last frame's centre.
fn arc_end(at: usize, angle: usize) -> impl Fn(&mut [f64], [f64; 2]) {
    move |x, cursor| {
        let (dx, dy) = (cursor[0] - x[at], cursor[1] - x[at + 1]);
        x[at + 2] = dx.hypot(dy);
        x[at + angle] = dy.atan2(dx).to_degrees();
    }
}

fn hold(index: u32, point: PointSelector) -> Constraint {
    c_target(ConstraintKind::Fixed, index, point)
}

fn on(a: Ref, b: Ref) -> Constraint {
    cons(ConstraintKind::Coincident, ab(a, b))
}

fn gap(kind: ConstraintKind, a: u32, b: u32, value: f64) -> Constraint {
    Constraint {
        sign: Some(1.0),
        ..cons_v(kind, ab(e_ref(a, WHOLE), e_ref(b, WHOLE)), value)
    }
}

/// A held line on y = 0 and an arc five above it, then what `more` adds.
fn arc_over_a_line(more: Vec<Entity>, params: &[f64], rows: Vec<Constraint>) -> Scene {
    let mut entities = vec![line(0), ent(Kind::Arc, 4)];
    entities.extend(more);
    let mut drawn = vec![-20.0, 0.0, 20.0, 0.0, 0.0, 8.0, 3.0, 0.0, 90.0];
    drawn.extend(params);
    let mut all = vec![hold(0, WHOLE), gap(ConstraintKind::LineDistance, 0, 1, 5.0)];
    all.extend(rows);
    Scene {
        entities,
        drawn,
        rows: all,
        pulled: 1,
    }
}

/// The largest change of one param between neighbouring frames.
fn jump(frames: &[Vec<f64>], slot: usize) -> f64 {
    let steps = frames.windows(2).map(|w| (w[1][slot] - w[0][slot]).abs());
    steps.fold(0.0, f64::max)
}

#[test]
fn a_pulled_arc_end_resizes_without_flicker() {
    let scene = arc_over_a_line(vec![], &[], vec![]);
    // Resting: the frames settle on one arc that ends under the cursor.
    let rest = scene.pull(&[[0.0, 13.0]; 20], arc_end(4, 4));
    let last = rest.last().unwrap();
    assert!((last[5] + last[6] - 13.0).abs() < 0.05, "{last:?}");
    assert!((last[5] - last[6] - 5.0).abs() < 1e-3, "{last:?}");
    assert!((last[6] - 4.0).abs() < 0.05, "{last:?}");
    assert!(jump(&rest[12..], 6) < 0.01, "{:?}", jump(&rest[12..], 6));

    // Uneven steps up: the radius never goes back.
    let steps = [
        11.0, 11.2, 11.9, 12.0, 12.6, 13.0, 13.6, 13.7, 14.4, 14.5, 15.0,
    ];
    let cursors: Vec<[f64; 2]> = steps.iter().map(|&y| [0.0, y]).collect();
    let frames = scene.pull(&cursors, arc_end(4, 4));
    for w in frames.windows(2) {
        assert!(w[1][6] > w[0][6] - 1e-3, "{} after {}", w[1][6], w[0][6]);
    }
}

#[test]
fn a_pulled_point_on_the_rim_resizes_the_circle() {
    let point_distance = ConstraintKind::PointDistance;
    for chained in [false, true] {
        // The circle's centre is held; P answers the gap. Chained, the cursor
        // pulls a second point that only sits on the one on the rim.
        let mut entities = vec![ent(Kind::Circle, 0), point(3), point(5)];
        let mut drawn = vec![10.0, 0.0, 3.0, 0.0, 0.0, 10.0, 3.0];
        let mut rows = vec![
            hold(0, CENTER),
            on(e_ref(2, WHOLE), e_ref(0, WHOLE)),
            gap(point_distance, 1, 0, 7.0),
        ];
        if chained {
            entities.push(point(7));
            drawn.extend([10.0, 3.0]);
            rows.push(on(e_ref(3, WHOLE), e_ref(2, WHOLE)));
        }
        let pulled = entities.len() - 1;
        let at = entities[pulled].param_offset;
        let scene = Scene {
            entities,
            drawn,
            rows,
            pulled,
        };
        let cursors: Vec<[f64; 2]> = [3.5, 5.0, 5.1, 8.0, 8.0, 8.0, 8.0]
            .iter()
            .map(|&y| [10.0, y])
            .collect();
        let frames = scene.pull(&cursors, |x, cursor| pair(x, at, cursor));
        let x = frames.last().unwrap();
        assert!((x[2] - 8.0).abs() < 0.05, "chained {chained}: {x:?}");
        let distance = (x[3] - x[0]).hypot(x[4] - x[1]) - x[2];
        assert!((distance - 7.0).abs() < 1e-3, "chained {chained}: {x:?}");
    }
}

#[test]
fn a_pulled_line_end_joined_to_an_arc_resizes_it() {
    let joined = on(e_ref(2, START), e_ref(1, END));
    for centre_held in [true, false] {
        let mut rows = vec![joined.clone()];
        if centre_held {
            // The measured line gives way instead.
            rows.push(hold(1, CENTER));
        }
        let mut scene = arc_over_a_line(vec![line(9)], &[0.0, 11.0, -9.0, 14.0], rows);
        if centre_held {
            scene.rows.remove(0);
        }
        scene.pulled = 2;
        let y = [11.4, 12.0, 12.1, 13.0, 13.0, 13.0, 13.0, 13.0];
        let cursors: Vec<[f64; 2]> = y.iter().map(|&y| [0.0, y]).collect();
        let frames = scene.pull(&cursors, |x, cursor| pair(x, 9, cursor));
        let x = frames.last().unwrap();
        let top = [
            x[4] + x[6] * x[8].to_radians().cos(),
            x[5] + x[6] * x[8].to_radians().sin(),
        ];
        assert!((top[1] - 13.0).abs() < 0.1, "{centre_held} {x:?}");
        assert!(x[6] > 3.9, "centre held {centre_held}: {x:?}");
        assert!(jump(&frames[5..], 6) < 0.01, "centre held {centre_held}");
        for w in frames.windows(2) {
            assert!(w[1][6] > w[0][6] - 1e-3, "{centre_held} {w:?}");
        }
    }
}

/// The far end of the joined line is not on the rim, and the line is free to
/// answer the pull on its own.
#[test]
fn pulling_the_far_end_of_a_joined_line_keeps_the_radius() {
    let joined = on(e_ref(2, START), e_ref(1, END));
    let mut scene = arc_over_a_line(vec![line(9)], &[0.0, 11.0, -9.0, 14.0], vec![joined]);
    scene.pulled = 2;
    // With a set length the arc has to follow, and moves.
    let length = cons_v(ConstraintKind::Length, vec![target(2, WHOLE)], 90f64.sqrt());
    for more in [None, Some(length)] {
        scene.rows.extend(more);
        let cursors = [[-9.0, 15.0], [-10.0, 15.5], [-12.0, 14.0], [-12.0, 14.0]];
        for x in scene.pull(&cursors, |x, cursor| pair(x, 11, cursor)) {
            assert!((x[6] - 3.0).abs() < 1e-9, "{x:?}");
        }
    }
}

/// Two shapes: a line with a point beside it, and maybe a circle and a point
/// with a rim distance between them.
#[test]
fn a_rim_distance_elsewhere_leaves_a_drag_as_it_was() {
    let pull = |with_rim: bool| {
        let mut rows = vec![
            hold(0, WHOLE),
            cons_v(
                ConstraintKind::PointDistance,
                ab(e_ref(0, WHOLE), e_ref(1, START)),
                6.0,
            ),
            cons_v(ConstraintKind::Length, vec![target(1, WHOLE)], 9.0),
        ];
        if with_rim {
            rows.push(gap(ConstraintKind::PointDistance, 2, 3, 7.0));
        }
        let scene = Scene {
            entities: vec![point(0), line(2), point(6), ent(Kind::Circle, 8)],
            drawn: vec![0.0, 0.0, 6.0, 0.0, 15.0, 0.0, 50.0, 50.0, 60.0, 50.0, 3.0],
            rows,
            pulled: 1,
        };
        let cursors = [[5.0, 9.0], [-3.0, 12.0], [-14.0, 2.0]];
        scene.pull(&cursors, |x, cursor| pair(x, 2, cursor))
    };
    for (with, without) in pull(true).iter().zip(pull(false)) {
        for i in 0..6 {
            assert!((with[i] - without[i]).abs() < 1e-7, "{with:?} {without:?}");
        }
    }
}

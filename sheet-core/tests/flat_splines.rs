//! Freeform outline edges. The facts sample one finely, which is often far more
//! points than one fitted spline takes, and the flat still has to follow every
//! one of them.

use sheet_core::model::*;
use std::f64::consts::PI;

#[path = "common/plate.rs"]
mod plate;
use plate::plate_facts;

/// The plate with its far edge (y = 60) and the same edge below it bent into
/// `periods` sine waves of height `rise`, sampled at `count` points.
fn wavy_plate(count: usize, periods: f64, rise: f64) -> (SheetFacts, Vec<P2>) {
    let mut facts = plate_facts();
    let wave: Vec<P2> = (0..count)
        .map(|i| {
            let x = 100.0 * (1.0 - i as f64 / (count - 1) as f64);
            [x, 60.0 + rise * (2.0 * PI * periods * x / 100.0).sin()]
        })
        .collect();
    for (edge, z) in [(2, 2.0), (6, 0.0)] {
        facts.edges[edge].curve = Curve::Sampled {
            points: wave.iter().map(|p| [p[0], p[1], z]).collect(),
            closed: false,
        };
    }
    // Whole waves cancel, a last half wave stands above the straight edge.
    let extra = rise * 100.0 / (2.0 * PI * periods) * (1.0 - (2.0 * PI * periods).cos());
    for face in [0, 1] {
        facts.faces[face].area += extra;
    }
    (facts, wave)
}

fn at(poles: &[P2], t: f64) -> P2 {
    let s = 1.0 - t;
    [0, 1].map(|i| {
        s * s * s * poles[0][i]
            + 3.0 * s * s * t * poles[1][i]
            + 3.0 * s * t * t * poles[2][i]
            + t * t * t * poles[3][i]
    })
}

/// The distance from `p` to a spline's Bezier pieces, refined from the nearest
/// of the points at every quarter of a piece.
fn off_curve(poles: &[P2], p: P2) -> f64 {
    let pieces = poles.len() / 3;
    let d = |s: f64| {
        let s = s.clamp(0.0, pieces as f64);
        let i = (s as usize).min(pieces - 1);
        let q = at(&poles[3 * i..3 * i + 4], s - i as f64);
        (q[0] - p[0]).hypot(q[1] - p[1])
    };
    let mut best = (0..=4 * pieces)
        .map(|i| i as f64 / 4.0)
        .min_by(|a, b| d(*a).total_cmp(&d(*b)))
        .unwrap();
    let mut step = 0.25;
    while step > 1e-9 {
        for next in [best - step, best + step] {
            if d(next) < d(best) {
                best = next;
            }
        }
        step /= 1.5;
    }
    d(best)
}

fn follows_the_wave(count: usize, periods: f64, rise: f64) -> usize {
    let (facts, wave) = wavy_plate(count, periods, rise);
    let want = facts.faces[0].area;
    let (out, _) = sheet_core::recognize(&facts)
        .unwrap_or_else(|r| panic!("{count} points, {periods} waves: {r:?}"));
    let poles = out.flat.outer.iter().find_map(|c| match c {
        FlatCurve::Spline { poles, knots, .. } => {
            assert_eq!(poles.len(), 3 * (knots.len() - 1) + 1);
            assert!(knots.windows(2).all(|w| w[0] < w[1]), "knots go up");
            Some(poles.clone())
        }
        _ => None,
    });
    let poles = poles.expect("the freeform edge stays a curve");
    // The flat has its own frame, turned and maybe mirrored, so a wave point is
    // found by its place from the two ends of the edge.
    let (from, to) = (poles[0], *poles.last().unwrap());
    let len = (to[0] - from[0]).hypot(to[1] - from[1]);
    let u = [(to[0] - from[0]) / len, (to[1] - from[1]) / len];
    let worst = [1.0, -1.0]
        .map(|side| {
            wave.iter()
                .step_by(wave.len() / 60)
                .map(|p| {
                    let (a, b) = (100.0 - p[0], (p[1] - 60.0) * side);
                    off_curve(
                        &poles,
                        [from[0] + a * u[0] - b * u[1], from[1] + a * u[1] + b * u[0]],
                    )
                })
                .fold(0.0, f64::max)
        })
        .into_iter()
        .fold(f64::INFINITY, f64::min);
    assert!(worst < 2e-6, "{count} points: {worst} off the curve");
    assert!(
        (out.flat.area - want).abs() < 1e-4,
        "{count} points: area {} vs {want}",
        out.flat.area
    );
    poles.len() / 3
}

#[test]
fn an_edge_with_more_points_than_a_spline_takes_still_follows_them() {
    // Few enough points for one spline, then many more on the same smooth wave.
    assert_eq!(follows_the_wave(64, 0.5, 3.0), 63);
    assert_eq!(follows_the_wave(65, 0.5, 3.0), 63);
    assert_eq!(follows_the_wave(257, 0.5, 3.0), 63);
}

#[test]
fn a_shape_one_spline_can_not_follow_is_chained_from_several() {
    assert!(follows_the_wave(2001, 20.5, 1.0) > 63);
}

#[test]
fn a_repeated_point_does_not_turn_the_edge_into_its_chord() {
    let (mut facts, _) = wavy_plate(33, 0.5, 3.0);
    for edge in [2, 6] {
        if let Curve::Sampled { points, .. } = &mut facts.edges[edge].curve {
            points.insert(10, points[10]);
        }
    }
    let (out, _) = sheet_core::recognize(&facts).expect("recognizes");
    assert!((out.flat.area - facts.faces[0].area).abs() < 1e-2);
}

/// The box and the thinnest web follow the curve between the fit points too.
#[test]
fn the_box_and_the_web_of_a_thinned_edge_are_those_of_the_curve() {
    let (mut facts, _) = wavy_plate(1001, 0.5, 3.0);
    plate::with_hole(&mut facts, 50.0, 57.0, 5.0);
    let (out, _) = sheet_core::recognize(&facts).expect("recognizes");
    let size = [0, 1].map(|i| out.flat.bbox[1][i] - out.flat.bbox[0][i]);
    let tall = size[0].min(size[1]);
    assert!((tall - 63.0).abs() < 1e-6, "box {size:?}");
    assert!(
        (out.flat.min_web - 1.0).abs() < 1e-3,
        "web {}",
        out.flat.min_web
    );
}

/// A knot span belongs to its piece, so both have to turn round together. The
/// solid and the DXF read the two side by side.
#[test]
fn a_reversed_spline_keeps_every_knot_span_with_its_piece() {
    let curve = FlatCurve::Spline {
        poles: (0..7).map(|i| [f64::from(i), 0.0]).collect(),
        knots: vec![0.0, 1.0, 4.0],
        source_edge: None,
    };
    let FlatCurve::Spline { poles, knots, .. } = curve.reversed() else {
        panic!("still a spline");
    };
    assert_eq!(poles[0], [6.0, 0.0]);
    assert_eq!(knots, vec![0.0, 3.0, 4.0]);
}

//! A diameter, radius or angle too small for its arrowheads turns them
//! outside, tips still on the rim or the legs, as a narrow linear dimension
//! does. The room is measured on the sheet, along the line the arrows sit on.

use super::radial::{angle_dimension, arcs, assert_clear, lines, on_ray, plain, polar, radial};
use super::*;

/// Two arrowheads, or one, plus the clearance between them.
const TWO_ARROWS: f64 = 7.0;
const ONE_ARROW: f64 = 4.0;
/// One arrowhead plus its tail: how far the line runs past an outside arrow.
const TAIL: f64 = 3.0 + style::OUTSIDE_ARROW_TAIL_MM;

/// Whether every arrow at a rim about the sheet origin points in at it.
fn all_point_in(primitives: &[Primitive], count: usize, case: &str) -> bool {
    let axes = arrow_axes(primitives);
    assert_eq!(axes.len(), count, "{case}: arrow count");
    let inward: Vec<bool> = axes
        .iter()
        .map(|(tip, axis)| {
            assert!(on_ray(*axis, unit(*tip).unwrap()), "{case}: radial arrow");
            tip[0] * axis[0] + tip[1] * axis[1] < 0.0
        })
        .collect();
    assert!(
        inward.iter().all(|turned| *turned == inward[0]),
        "{case}: the arrows turn together"
    );
    inward[0]
}

/// The least and greatest station of the drawn lines along `direction`.
fn extent(primitives: &[Primitive], direction: [f64; 2]) -> (f64, f64) {
    lines(primitives)
        .iter()
        .flat_map(|(a, b)| [*a, *b])
        .map(|point| point[0] * direction[0] + point[1] * direction[1])
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), s| {
            (low.min(s), high.max(s))
        })
}

#[test]
fn a_diameter_turns_its_arrows_outside_below_two_arrowheads() {
    for (across, turned) in [(TWO_ARROWS - 0.1, true), (TWO_ARROWS + 0.1, false)] {
        for degrees in [0.0, 40.0, 90.0, 215.0] {
            let radius = across * 0.5;
            let primitives = radial(polar(degrees, 20.0), &plain("Ø7"), radius, true, None);
            let case = format!("{across} across at {degrees}");
            assert_clear(&primitives, &case);
            assert_eq!(all_point_in(&primitives, 2, &case), turned, "{case}");
            // The line crosses the circle and backs the far arrow with a
            // tail; on the text's side it runs on to the label anyway.
            let (tip, _) = arrow_axes(&primitives)[0];
            let back = unit(tip).unwrap();
            let (_, far) = extent(&primitives, back);
            let expected = radius + if turned { TAIL } else { 0.0 };
            assert!((far - expected).abs() <= 1e-9, "{case}: ends at {far}");
            assert!(
                extent(&primitives, [-back[0], -back[1]]).1 > radius + TAIL,
                "{case}: runs on to the text"
            );
        }
    }
}

#[test]
fn a_tight_diameter_with_its_text_inside_keeps_both_tails() {
    let primitives = radial([0.5, 0.0], &plain("Ø4"), 2.0, true, None);
    let case = "text over the circle";
    assert!(all_point_in(&primitives, 2, case), "{case}");
    let (low, high) = extent(&primitives, [1.0, 0.0]);
    assert!(low <= -2.0 - TAIL + 1e-9 && high >= 2.0 + TAIL - 1e-9);
    assert_clear(&primitives, case);
}

#[test]
fn the_room_for_the_arrows_is_measured_on_the_sheet() {
    // The same 4 mm radius at 1:2 and at 2:1.
    for (scale, turned) in [(0.5, true), (2.0, false)] {
        let placement = Placement {
            scale,
            ..sheet_placement()
        };
        let store = ResolutionStore::default();
        let def = test_def([20.0, 8.0]);
        let context = test_context(&def, &placement, &store);
        let mut pen = Pen::new(&context);
        pen.circle(&plain("Ø8"), [0.0, 0.0], 4.0, true, None);
        let case = format!("at scale {scale}");
        assert_clear(&pen.primitives, &case);
        assert_eq!(all_point_in(&pen.primitives, 2, &case), turned, "{case}");
    }
}

#[test]
fn a_radius_turns_its_arrow_outside_below_one_arrowhead() {
    let quarter = Some((0.0, HALF_PI));
    for (radius, turned) in [(ONE_ARROW - 0.1, true), (ONE_ARROW + 0.1, false)] {
        for (span, degrees, extensions) in
            [(None, 30.0, 0), (quarter, 45.0, 0), (quarter, -60.0, 1)]
        {
            let primitives = radial(polar(degrees, 18.0), &plain("R4"), radius, false, span);
            let case = format!("R{radius} at {degrees} on {span:?}");
            assert_clear(&primitives, &case);
            assert_eq!(all_point_in(&primitives, 1, &case), turned, "{case}");
            let (tip, _) = arrow_axes(&primitives)[0];
            assert!((tip[0].hypot(tip[1]) - radius).abs() <= 1e-9, "{case}");
            assert_eq!(arcs(&primitives).len(), extensions, "{case}: extension");
            assert!(
                lines(&primitives).iter().any(|(a, _)| *a == [0.0, 0.0]),
                "{case}: the leader still starts at the centre"
            );
        }
    }
}

#[test]
fn a_text_close_to_a_tight_circle_stays_clear_all_around() {
    // Dragged around a small circle the label never lies on a stroke.
    for diameter in [false, true] {
        for radius in [0.5, 2.0, 3.0] {
            for step in 0..72 {
                let degrees = f64::from(step) * 5.0;
                for past in [2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 9.0, 12.0] {
                    let text_at = polar(degrees, radius + past);
                    let primitives = radial(text_at, &plain("R2"), radius, diameter, None);
                    let case = format!("r {radius}, {past} past the rim at {degrees}");
                    assert_clear(&primitives, &case);
                    assert!(all_point_in(&primitives, 1 + usize::from(diameter), &case));
                }
            }
        }
    }
}

#[test]
fn an_oblique_circle_measures_its_room_along_the_leader() {
    // 12 mm across one way and 4 mm across the other.
    let (u, v) = ([6.0, 0.0], [0.0, 2.0]);
    for (text_at, turned) in [([25.0, 0.0], false), ([0.0, 20.0], true)] {
        let placement = sheet_placement();
        let store = ResolutionStore::default();
        let def = test_def(text_at);
        let context = test_context(&def, &placement, &store);
        let mut pen = Pen::new(&context);
        pen.ellipse(&plain("Ø12"), [0.0, 0.0], u, v, true, None);
        let case = format!("oblique toward {text_at:?}");
        assert_clear(&pen.primitives, &case);
        assert_eq!(all_point_in(&pen.primitives, 2, &case), turned, "{case}");
    }
}

#[test]
fn turned_angle_arrows_stay_off_a_label_that_fits_between_the_legs() {
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def([13.0, 0.0]);
    let context = test_context(&def, &placement, &store);
    let mut pen = Pen::new(&context);
    pen.angle(
        &plain("30°"),
        [0.0, 0.0],
        polar(-15.0, 1.0),
        polar(15.0, 1.0),
        30.0_f64.to_radians(),
        [None, None],
    );
    assert_clear(&pen.primitives, "30 degrees about +x");
    let axes = arrow_axes(&pen.primitives);
    assert!(axes[0].1[1] > 0.0 && axes[1].1[1] < 0.0, "turned: {axes:?}");
}

/// Whether each arrow of an angle about the origin, its first leg on +x,
/// points into the sweep from outside it.
fn angle_turned(primitives: &[Primitive], sweep: f64, case: &str) -> bool {
    let axes = arrow_axes(primitives);
    assert_eq!(axes.len(), 2, "{case}: two arrows");
    let end = sweep.to_radians();
    let first = axes[0].1[1] > 0.0;
    let second = axes[1].1[0] * -end.sin() + axes[1].1[1] * end.cos() < 0.0;
    assert_eq!(first, second, "{case}: the arrows turn together");
    first
}

#[test]
fn a_short_angle_arc_turns_its_arrows_outside_the_legs() {
    let (sweep, radius) = (30.0_f64, 12.0);
    let primitives = angle_dimension(sweep, polar(sweep * 0.5, radius));
    let case = format!("{sweep} degrees at {radius}");
    assert!(angle_turned(&primitives, sweep, &case), "{case}");
    // The arc carries on past both legs by a tail.
    let drawn = arcs(&primitives);
    assert_eq!(drawn.len(), 1, "{case}: one arc");
    let (_, _, low, high) = drawn[0];
    assert!((low + TAIL / radius).abs() <= 1e-9, "{case}: {low}");
    assert!(
        (high - sweep.to_radians() - TAIL / radius).abs() <= 1e-9,
        "{case}: {high}"
    );
    // Tips on the legs, bases on the arc.
    for ((tip, axis), leg) in arrow_axes(&primitives).iter().zip([0.0, sweep]) {
        close_point(*tip, polar(leg, radius));
        let base = [tip[0] - axis[0], tip[1] - axis[1]];
        assert!((base[0].hypot(base[1]) - radius).abs() <= 1e-9, "{case}");
    }
}

#[test]
fn an_angle_label_past_a_leg_turns_the_arrows() {
    // Room for both arrows (10.5 mm of arc), but the text sits on a leg.
    let primitives = angle_dimension(20.0, polar(2.0, 30.0));
    assert!(angle_turned(&primitives, 20.0, "text on a leg"));
}

#[test]
fn a_wide_angle_keeps_its_arrows_inside() {
    for sweep in [40.0, 120.0, 180.0] {
        let primitives = angle_dimension(sweep, polar(sweep * 0.5, 30.0));
        let case = format!("{sweep} degrees");
        assert_clear(&primitives, &case);
        assert!(!angle_turned(&primitives, sweep, &case), "{case}");
        for (_, _, start, end) in arcs(&primitives) {
            assert!(start >= -1e-9 && end <= sweep.to_radians() + 1e-9, "{case}");
        }
    }
}

#[test]
fn the_tails_of_a_nearly_full_sweep_stay_apart() {
    // The text sits on the first leg, so the arrows turn into the gap.
    let sweep = 340.0;
    let primitives = angle_dimension(sweep, polar(1.0, 10.0));
    let case = format!("{sweep} degrees");
    assert!(angle_turned(&primitives, sweep, &case), "{case}");
    let drawn = arcs(&primitives);
    assert_eq!(drawn.len(), 1, "{case}: one arc");
    let (_, _, low, high) = drawn[0];
    assert!(high - low < std::f64::consts::TAU - 0.05, "{case}");
}

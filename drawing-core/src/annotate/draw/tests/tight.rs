//! A diameter, radius or angle too small for its arrowheads turns them
//! outside, tips still on the rim or the legs, as a narrow linear dimension
//! does. The room is measured on the sheet, along the line the arrows sit on.
//! A diameter label reaching past the rim turns them too; a radius label does
//! not.

use super::radial::{angle_dimension, arcs, assert_clear, lines, on_ray, plain, polar, radial};
use super::*;
use crate::annotate::label::DESCENDER;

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
            // The label fits inside the rim, so only the room decides.
            let primitives = radial(polar(degrees, 0.3), &plain("7"), radius, true, None);
            let case = format!("{across} across at {degrees}");
            assert_clear(&primitives, &case);
            assert_eq!(all_point_in(&primitives, 2, &case), turned, "{case}");
            // The line crosses the circle and backs each turned arrow with a
            // tail.
            let (low, high) = extent(&primitives, polar(degrees, 1.0));
            let expected = radius + if turned { TAIL } else { 0.0 };
            assert!((low + expected).abs() <= 1e-9, "{case}: starts at {low}");
            assert!((high - expected).abs() <= 1e-9, "{case}: ends at {high}");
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
        // A label that fits the smaller circle too leaves the room to decide.
        let def = test_def([0.4, 0.3]);
        let context = test_context(&def, &placement, &store);
        let mut pen = Pen::new(&context);
        pen.circle(&plain("8"), [0.0, 0.0], 4.0, true, None);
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
    // The label fits inside the rim both ways.
    for (text_at, turned) in [([0.5, 0.0], false), ([0.0, 0.5], true)] {
        let placement = sheet_placement();
        let store = ResolutionStore::default();
        let def = test_def(text_at);
        let context = test_context(&def, &placement, &store);
        let mut pen = Pen::new(&context);
        pen.ellipse(&plain("8"), [0.0, 0.0], u, v, true, None);
        let case = format!("oblique toward {text_at:?}");
        assert_clear(&pen.primitives, &case);
        assert_eq!(all_point_in(&pen.primitives, 2, &case), turned, "{case}");
    }
}

/// Half the length of a label centred on its text point, read along its line.
fn half_width(body: &str) -> f64 {
    text::width(body, style::TEXT_NORMAL_MM) * 0.5
}

#[test]
fn a_diameter_turns_its_arrows_outside_with_its_text() {
    let (radius, body) = (25.0, "Ø50");
    // Well outside, then just inside the rim with the label reaching over it.
    for station in [45.0, radius - 1.0] {
        for degrees in [0.0, 40.0, 90.0, 135.0, 215.0, 300.0] {
            let primitives = radial(polar(degrees, station), &plain(body), radius, true, None);
            let case = format!("text {station} from the centre at {degrees}");
            assert_clear(&primitives, &case);
            assert!(all_point_in(&primitives, 2, &case), "{case}");
            let (low, high) = extent(&primitives, polar(degrees, 1.0));
            assert!(
                (low + radius + TAIL).abs() <= 1e-9,
                "{case}: a tail behind the far arrow, {low}"
            );
            let label_end = station + half_width(body);
            assert!(
                high >= radius + TAIL - 1e-9 && high > label_end,
                "{case}: runs on under the text, {high}"
            );
        }
    }
}

#[test]
fn a_roomy_diameter_with_its_text_inside_keeps_its_arrows_inside() {
    for degrees in [0.0, 40.0, 90.0, 215.0] {
        let primitives = radial(polar(degrees, 10.0), &plain("Ø50"), 25.0, true, None);
        let case = format!("text inside at {degrees}");
        assert_clear(&primitives, &case);
        assert!(!all_point_in(&primitives, 2, &case), "{case}");
        let (low, high) = extent(&primitives, polar(degrees, 1.0));
        assert!((low + 25.0).abs() <= 1e-9, "{case}: starts at {low}");
        assert!((high - 25.0).abs() <= 1e-9, "{case}: ends at {high}");
    }
}

#[test]
fn an_oblique_diameter_turns_its_arrows_where_the_leader_meets_the_rim() {
    // 40 mm across one way and 20 mm across the other: a text 14 mm out is
    // inside along the long axis and outside along the short one.
    let (u, v) = ([20.0, 0.0], [0.0, 10.0]);
    for (text_at, turned) in [
        ([35.0, 0.0], true),
        ([0.0, 25.0], true),
        ([14.0, 0.0], false),
        ([0.0, 14.0], true),
    ] {
        let placement = sheet_placement();
        let store = ResolutionStore::default();
        let def = test_def(text_at);
        let context = test_context(&def, &placement, &store);
        let mut pen = Pen::new(&context);
        pen.ellipse(&plain("Ø40"), [0.0, 0.0], u, v, true, None);
        let case = format!("oblique text at {text_at:?}");
        assert_clear(&pen.primitives, &case);
        assert_eq!(all_point_in(&pen.primitives, 2, &case), turned, "{case}");
    }
}

#[test]
fn a_radius_keeps_its_arrow_inside_when_its_text_is_outside() {
    for station in [45.0, 24.0] {
        for degrees in [0.0, 40.0, 90.0, 215.0] {
            let primitives = radial(polar(degrees, station), &plain("R25"), 25.0, false, None);
            let case = format!("radius text {station} from the centre at {degrees}");
            assert_clear(&primitives, &case);
            assert!(!all_point_in(&primitives, 1, &case), "{case}");
        }
    }
}

#[test]
fn a_diameter_text_dragged_across_the_rim_stays_clear() {
    let (radius, body) = (25.0, "Ø50");
    for direction in 0..72 {
        let degrees = f64::from(direction) * 5.0;
        for step in 0..=80 {
            let station = 15.0 + f64::from(step) * 0.25;
            let primitives = radial(polar(degrees, station), &plain(body), radius, true, None);
            let case = format!("text {station} from the centre at {degrees}");
            assert_clear(&primitives, &case);
            // The arrows turn as the label's outer end passes the rim, and
            // back at the same place.
            assert_eq!(
                all_point_in(&primitives, 2, &case),
                station + half_width(body) > radius,
                "{case}"
            );
        }
    }
}

/// The stations every text of the label covers along `direction`, which runs
/// along the reading direction or against it.
fn label_span(primitives: &[Primitive], direction: [f64; 2]) -> (f64, f64) {
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for primitive in primitives {
        if let Primitive::Text {
            at,
            height,
            text: body,
            angle,
            ..
        } = primitive
        {
            let width = text::width(body, *height);
            for along in [0.0, width] {
                let point = [at[0] + angle.cos() * along, at[1] + angle.sin() * along];
                let station = point[0] * direction[0] + point[1] * direction[1];
                low = low.min(station);
                high = high.max(station);
            }
        }
    }
    (low, high)
}

fn stacked_sixteen() -> Label {
    Label {
        main: "Ø16".to_string(),
        suffix: None,
        above: Some("+0.021".to_string()),
        below: Some("-0.015".to_string()),
    }
}

#[test]
fn a_toleranced_diameter_label_turns_the_arrows_past_either_rim() {
    // The tolerance follows the value in reading direction, so a text just on
    // the reading-start side of the centre runs back past the opposite rim.
    let stacked = stacked_sixteen();
    let inline = Label {
        main: "Ø16".to_string(),
        suffix: Some("±0.021".to_string()),
        above: None,
        below: None,
    };
    // Both sides of the leader, and a circle with room for the arrows or none.
    let (mut toward_text, mut behind) = (0, 0);
    for (body, name) in [(&stacked, "stacked"), (&inline, "inline")] {
        for radius in [2.0, 8.0, 25.0] {
            for degrees in [0.0, 180.0, 40.0, 220.0, 90.0, 270.0, 135.0, 315.0] {
                for station in [0.5, 3.0, 6.0] {
                    let primitives = radial(polar(degrees, station), body, radius, true, None);
                    let case = format!("{name} r {radius}, {station} out at {degrees}");
                    assert_clear(&primitives, &case);
                    let direction = polar(degrees, 1.0);
                    let (low, high) = label_span(&primitives, direction);
                    let (past_low, past_high) = (low < -radius, high > radius);
                    let turned = 2.0 * radius < TWO_ARROWS || past_low || past_high;
                    assert_eq!(all_point_in(&primitives, 2, &case), turned, "{case}");

                    // A label past both rims reads from its centre's side.
                    let text_high = past_high && (!past_low || low + high >= 0.0);
                    let text_low = past_low && !text_high;
                    let rim = radius + if turned { TAIL } else { 0.0 };
                    let (mut start, mut end) = (-rim, rim);
                    if text_high {
                        end = end.max(high + LABEL_GAP_MM);
                        toward_text += 1;
                    }
                    if text_low {
                        start = start.min(low - LABEL_GAP_MM);
                        behind += 1;
                    }
                    let drawn = extent(&primitives, direction);
                    assert!(
                        (drawn.0 - start).abs() <= 1e-9 && (drawn.1 - end).abs() <= 1e-9,
                        "{case}: drawn {drawn:?}, expected {start} to {end}"
                    );
                }
            }
        }
    }
    assert!(toward_text > 0 && behind > 0, "both overhangs are covered");
}

#[test]
fn a_tolerance_running_back_past_the_far_rim_turns_the_arrows() {
    for x in [-3.0, 0.5] {
        let primitives = radial([x, 0.0], &stacked_sixteen(), 8.0, true, None);
        let case = format!("Ø16 with limits at x = {x}");
        assert_clear(&primitives, &case);
        assert!(all_point_in(&primitives, 2, &case), "{case}");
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

/// The directions, in radians about `near`, of the corners of the one text
/// drawn, seen from the origin: the least and the greatest.
fn label_directions(primitives: &[Primitive], near: f64) -> (f64, f64) {
    let corners = primitives.iter().find_map(|primitive| match primitive {
        Primitive::Text {
            at,
            height,
            text: body,
            angle,
            ..
        } => {
            let width = text::width(body, *height);
            let (sin, cos) = angle.sin_cos();
            Some(
                [
                    [0.0, -height * DESCENDER],
                    [width, -height * DESCENDER],
                    [width, *height],
                    [0.0, *height],
                ]
                .map(|[x, y]| [at[0] + x * cos - y * sin, at[1] + x * sin + y * cos]),
            )
        }
        _ => None,
    });
    corners
        .expect("a label")
        .iter()
        .map(|[x, y]| near + wrap_half_turn(y.atan2(*x) - near))
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), at| {
            (low.min(at), high.max(at))
        })
}

/// An angle's arc, arrows and text. A label standing on a leg is crossed by
/// it: the text point is the user's choice.
fn without_legs(primitives: &[Primitive]) -> Vec<Primitive> {
    primitives
        .iter()
        .filter(|primitive| !matches!(primitive, Primitive::Line { .. }))
        .cloned()
        .collect()
}

#[test]
fn an_angle_arc_runs_on_under_a_label_outside_its_legs() {
    let radius = 30.0;
    for sweep in [15.0_f64, 90.0, 165.0] {
        // Just over a leg, then as far as the middle of the wedge beside it,
        // where the opposite wedge takes over.
        let beside = (180.0 - sweep) * 0.5;
        for past in [0.0, beside * 0.5, beside] {
            for (degrees, side) in [(sweep + past, 1), (-past, 0)] {
                let primitives = angle_dimension(sweep, polar(degrees, radius));
                let case = format!("{sweep} degrees with the text at {degrees}");
                assert_clear(&without_legs(&primitives), &case);
                assert!(angle_turned(&primitives, sweep, &case), "{case}");
                for ((tip, _), leg) in arrow_axes(&primitives).iter().zip([0.0, sweep]) {
                    close_point(*tip, polar(leg, radius));
                }
                let drawn = arcs(&primitives);
                assert_eq!(drawn.len(), 1, "{case}: one arc");
                let (_, _, start, end) = drawn[0];
                let (low, high) = label_directions(&primitives, degrees.to_radians());
                let tails = [-start, end - sweep.to_radians()];
                let under = [-low, high - sweep.to_radians()][side] + LABEL_GAP_MM / radius;
                assert!(
                    (tails[side] - under.max(TAIL / radius)).abs() <= 1e-9,
                    "{case}: the arc ends just past the label, {tails:?}"
                );
                assert!(
                    (tails[1 - side] - TAIL / radius).abs() <= 1e-9,
                    "{case}: an ordinary tail on the other side, {tails:?}"
                );
            }
        }
    }
}

#[test]
fn an_angle_arc_never_closes_under_its_label() {
    // Close to the vertex a label covers much of the turn, and a lost
    // dimension keeps its sector with the text anywhere around it.
    for sweep in [15.0, 90.0, 165.0, 340.0] {
        for radius in [5.0, 8.0, 30.0] {
            for step in 0..72 {
                let degrees = f64::from(step) * 5.0;
                let primitives = angle_dimension(sweep, polar(degrees, radius));
                let (_, _, start, end) = arcs(&primitives)[0];
                assert!(
                    start <= 1e-9 && end >= sweep.to_radians() - 1e-9,
                    "{sweep} degrees, text at {degrees} on {radius}: the sweep stays drawn"
                );
                assert!(
                    end - start < std::f64::consts::TAU - 0.05,
                    "{sweep} degrees, text at {degrees} on {radius}: {start} to {end}"
                );
            }
        }
    }
}

#[test]
fn an_angle_text_on_the_vertex_stands_on_the_least_arc_in_the_wedge() {
    for (sweep, turned) in [(15.0, true), (165.0, false)] {
        let primitives = angle_dimension(sweep, [0.0, 0.0]);
        let case = format!("{sweep} degrees with the text on the vertex");
        assert_clear(&without_legs(&primitives), &case);
        assert_eq!(angle_turned(&primitives, sweep, &case), turned, "{case}");
        let (_, radius, start, end) = arcs(&primitives)[0];
        assert_eq!(radius, 5.0, "{case}");
        assert!(end - start < std::f64::consts::PI, "{case}");
    }
}

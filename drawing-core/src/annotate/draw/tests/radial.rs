//! Radius, diameter and angle dimensions keep every line off their own text,
//! and a radius off an arc's sweep stays straight and overreaches the arc.
//!
//! The overlap check reads the primitives back: each `Text` becomes its
//! rotated box (width from `text::width`, height, descender margin), shrunk
//! by 0.05 mm, and no pen line, arrowhead edge or arc may enter one.

use super::*;
use crate::annotate::label::{Rim, DESCENDER};

const H: f64 = style::DIM_TEXT_HEIGHT_MM;
const SHRINK: f64 = 0.05;

#[derive(Debug)]
pub(super) struct TextBox {
    at: [f64; 2],
    dir: [f64; 2],
    up: [f64; 2],
    width: f64,
    height: f64,
    angle: f64,
}

impl TextBox {
    fn local(&self, point: [f64; 2]) -> [f64; 2] {
        let offset = [point[0] - self.at[0], point[1] - self.at[1]];
        [
            offset[0] * self.dir[0] + offset[1] * self.dir[1],
            offset[0] * self.up[0] + offset[1] * self.up[1],
        ]
    }

    /// Whether `point` lies in the box grown by `margin`.
    pub(super) fn within(&self, margin: f64, point: [f64; 2]) -> bool {
        let [along, across] = self.local(point);
        (-margin..=self.width + margin).contains(&along)
            && (-self.height * DESCENDER - margin..=self.height + margin).contains(&across)
    }

    fn centre(&self) -> [f64; 2] {
        let along = self.width * 0.5;
        let across = (self.height - self.height * DESCENDER) * 0.5;
        [
            self.at[0] + self.dir[0] * along + self.up[0] * across,
            self.at[1] + self.dir[1] * along + self.up[1] * across,
        ]
    }

    /// Whether the segment enters the shrunk box (Liang-Barsky clip).
    fn crossed_by(&self, a: [f64; 2], b: [f64; 2]) -> bool {
        let (p, q) = (self.local(a), self.local(b));
        let low = [SHRINK, -self.height * DESCENDER + SHRINK];
        let high = [self.width - SHRINK, self.height - SHRINK];
        let (mut t0, mut t1) = (0.0_f64, 1.0_f64);
        for axis in 0..2 {
            let d = q[axis] - p[axis];
            for (num, den) in [(p[axis] - low[axis], -d), (high[axis] - p[axis], d)] {
                if den.abs() <= 1e-15 {
                    if num < 0.0 {
                        return false;
                    }
                } else {
                    let t = num / den;
                    if den < 0.0 {
                        t0 = t0.max(t);
                    } else {
                        t1 = t1.min(t);
                    }
                }
            }
        }
        t0 <= t1
    }
}

pub(super) fn text_boxes(primitives: &[Primitive]) -> Vec<TextBox> {
    primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Text {
                at,
                height,
                text: body,
                angle,
                ..
            } => Some(TextBox {
                at: *at,
                dir: [angle.cos(), angle.sin()],
                up: [-angle.sin(), angle.cos()],
                width: text::width(body, *height),
                height: *height,
                angle: *angle,
            }),
            _ => None,
        })
        .collect()
}

/// Every pen stroke as segments: lines, arrowhead edges and finely chorded
/// arcs.
fn strokes(primitives: &[Primitive]) -> Vec<([f64; 2], [f64; 2])> {
    let mut out = Vec::new();
    let chords = |out: &mut Vec<_>, point: &dyn Fn(f64) -> [f64; 2], from: f64, to: f64| {
        let steps = 2000;
        for step in 0..steps {
            let t0 = from + (to - from) * step as f64 / steps as f64;
            let t1 = from + (to - from) * (step + 1) as f64 / steps as f64;
            out.push((point(t0), point(t1)));
        }
    };
    for primitive in primitives {
        match primitive {
            Primitive::Line { a, b, .. } => out.push((*a, *b)),
            Primitive::LwPolyline { points, .. } => {
                for index in 0..points.len() {
                    out.push((points[index], points[(index + 1) % points.len()]));
                }
            }
            Primitive::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ..
            } => {
                let point = |t: f64| [centre[0] + radius * t.cos(), centre[1] + radius * t.sin()];
                chords(&mut out, &point, *start_angle, *end_angle);
            }
            Primitive::EllipseArc {
                centre,
                a,
                b,
                rotation,
                start_angle,
                end_angle,
                ..
            } => {
                let point = |t: f64| {
                    let (x, y) = (a * t.cos(), b * t.sin());
                    [
                        centre[0] + x * rotation.cos() - y * rotation.sin(),
                        centre[1] + x * rotation.sin() + y * rotation.cos(),
                    ]
                };
                chords(&mut out, &point, *start_angle, *end_angle);
            }
            _ => {}
        }
    }
    out
}

pub(super) fn assert_clear(primitives: &[Primitive], case: &str) {
    let boxes = text_boxes(primitives);
    assert!(!boxes.is_empty(), "{case}: no text drawn");
    for text_box in &boxes {
        for (a, b) in strokes(primitives) {
            assert!(
                !text_box.crossed_by(a, b),
                "{case}: stroke {a:?} -> {b:?} crosses text {text_box:?}"
            );
        }
    }
}

pub(super) fn lines(primitives: &[Primitive]) -> Vec<([f64; 2], [f64; 2])> {
    primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Line { a, b, .. } => Some((*a, *b)),
            _ => None,
        })
        .collect()
}

pub(super) fn arcs(primitives: &[Primitive]) -> Vec<([f64; 2], f64, f64, f64)> {
    primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ..
            } => Some((*centre, *radius, *start_angle, *end_angle)),
            _ => None,
        })
        .collect()
}

fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

/// Whether `point` lies on the line through the origin along unit `dir`.
pub(super) fn on_ray(point: [f64; 2], dir: [f64; 2]) -> bool {
    cross(point, dir).abs() <= 1e-9
}

pub(super) fn polar(degrees: f64, length: f64) -> [f64; 2] {
    let angle = degrees.to_radians();
    [angle.cos() * length, angle.sin() * length]
}

pub(super) fn plain(body: &str) -> Label {
    label(body)
}

/// Draw one radial dimension about the sheet origin.
pub(super) fn radial(
    standard: Standard,
    text_at: [f64; 2],
    body: &Label,
    radius: f64,
    diameter: bool,
    span: Option<(f64, f64)>,
) -> Vec<Primitive> {
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def(text_at);
    let context = DimensionContext {
        standard,
        ..test_context(&def, &placement, &store)
    };
    let mut pen = Pen::new(&context);
    pen.circle(body, [0.0, 0.0], radius, diameter, span);
    pen.primitives
}

pub(super) fn angle_dimension(
    standard: Standard,
    sweep_degrees: f64,
    text_at: [f64; 2],
) -> Vec<Primitive> {
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def(text_at);
    let context = DimensionContext {
        standard,
        ..test_context(&def, &placement, &store)
    };
    let mut pen = Pen::new(&context);
    let sweep = sweep_degrees.to_radians();
    let body = plain(&format!("{sweep_degrees}°"));
    pen.angle(
        &body,
        [0.0, 0.0],
        [1.0, 0.0],
        [sweep.cos(), sweep.sin()],
        sweep,
    );
    pen.primitives
}

const SWEEP: [f64; 8] = [0.0, 30.0, 60.0, 90.0, 135.0, 200.0, 270.0, 315.0];

#[test]
fn a_radius_leader_never_crosses_its_text_iso() {
    for degrees in SWEEP {
        let toward = polar(degrees, 1.0);
        let primitives = radial(
            Standard::Iso,
            polar(degrees, 25.0),
            &plain("R10"),
            10.0,
            false,
            None,
        );
        let case = format!("ISO radius at {degrees} degrees");
        assert_clear(&primitives, &case);
        let leader = lines(&primitives);
        assert_eq!(leader.len(), 1, "{case}: one straight leader {leader:?}");
        let (a, b) = leader[0];
        assert!(
            on_ray(a, toward) && on_ray(b, toward),
            "{case}: leader leaves the text direction"
        );
        let text = &text_boxes(&primitives)[0];
        let far = [0.0, text.width]
            .iter()
            .flat_map(|along| {
                [-text.height * DESCENDER, text.height].map(|across| {
                    let point = [
                        text.at[0] + text.dir[0] * along + text.up[0] * across,
                        text.at[1] + text.dir[1] * along + text.up[1] * across,
                    ];
                    point[0] * toward[0] + point[1] * toward[1]
                })
            })
            .fold(f64::NEG_INFINITY, f64::max);
        let end = b[0] * toward[0] + b[1] * toward[1];
        assert!(
            end > far && end <= far + 1.5,
            "{case}: the leader ends at {end}, the label at {far}"
        );
        let centre = text.centre();
        assert!(
            cross(centre, toward).abs() > H * 0.5,
            "{case}: the text sits on its leader"
        );
    }
}

#[test]
fn a_radius_leader_never_crosses_its_text_ansi() {
    for degrees in SWEEP {
        let primitives = radial(
            Standard::Ansi,
            polar(degrees, 25.0),
            &plain("R10"),
            10.0,
            false,
            None,
        );
        let case = format!("ANSI radius at {degrees} degrees");
        assert_clear(&primitives, &case);
        let text = &text_boxes(&primitives)[0];
        assert_eq!(text.angle, 0.0, "{case}: ANSI text stays horizontal");
        let middle = text.at[1] + (text.height - text.height * DESCENDER) * 0.5;
        let (left, right) = (text.at[0], text.at[0] + text.width);
        let found = lines(&primitives).iter().any(|(a, b)| {
            (a[1] - middle).abs() <= 1e-9
                && (b[1] - middle).abs() <= 1e-9
                && ((b[0] - (left - 1.0)).abs() <= 0.1 || (b[0] - (right + 1.0)).abs() <= 0.1)
                && ((a[0] - b[0]).abs() - style::LEADER_LANDING_MM).abs() <= 1e-9
        });
        assert!(
            found,
            "{case}: no landing 1 mm short of the text: {:?}",
            lines(&primitives)
        );
        // The leader starts at the centre; the other line is the landing,
        // which carries on from the leader's end.
        let drawn = lines(&primitives);
        assert_eq!(drawn.len(), 2, "{case}: a leader and its landing {drawn:?}");
        let (leaders, landings): (Vec<_>, Vec<_>) = drawn
            .into_iter()
            .partition(|(a, _)| a[0].hypot(a[1]) <= 1e-9);
        assert_eq!(leaders.len(), 1, "{case}: one leader from the centre");
        let (_, b) = leaders[0];
        assert!(
            b[0].hypot(b[1]) > 10.0,
            "{case}: the leader runs past the rim"
        );
        close_point(landings[0].0, b);
    }
}

#[test]
fn a_radius_with_text_inside_clears_it() {
    let text_at = [6.0, 3.0];
    let toward = unit(text_at).unwrap();
    let iso = radial(Standard::Iso, text_at, &plain("R20"), 20.0, false, None);
    assert_clear(&iso, "ISO inside");
    let iso_lines = lines(&iso);
    assert_eq!(iso_lines.len(), 1, "ISO keeps one radial line");
    let end = iso_lines[0].1;
    assert!((end[0].hypot(end[1]) - 20.0).abs() <= 1e-9 && on_ray(end, toward));

    let ansi = radial(Standard::Ansi, text_at, &plain("R20"), 20.0, false, None);
    assert_clear(&ansi, "ANSI inside");
    let ansi_lines = lines(&ansi);
    assert_eq!(
        ansi_lines.len(),
        2,
        "ANSI breaks the radial line: {ansi_lines:?}"
    );
    for (a, b) in ansi_lines {
        assert!(
            on_ray(a, toward) && on_ray(b, toward),
            "the pieces stay on the radius"
        );
    }
}

#[test]
fn a_radius_off_an_arcs_sweep_overreaches_the_arc() {
    let radius = 10.0;
    for standard in [Standard::Iso, Standard::Ansi] {
        let primitives = radial(
            standard,
            polar(-30.0, 20.0),
            &plain("R10"),
            radius,
            false,
            Some((0.0, HALF_PI)),
        );
        let case = format!("{standard:?} text at -30 degrees");
        assert_clear(&primitives, &case);
        // Every line but an ANSI landing starts at the centre.
        let leaders: Vec<_> = lines(&primitives)
            .into_iter()
            .filter(|(a, _)| a[0].hypot(a[1]) <= 1e-9)
            .collect();
        assert_eq!(
            lines(&primitives).len(),
            leaders.len() + usize::from(standard == Standard::Ansi),
            "{case}: only the landing leaves the centre line"
        );
        assert_eq!(
            leaders.len(),
            1,
            "{case}: one straight leader, no kink: {leaders:?}"
        );
        let (a, b) = leaders[0];
        let leader = unit(b).unwrap();
        assert!(
            a[0].hypot(a[1]) <= 1e-9,
            "{case}: the leader starts at the centre"
        );
        if standard == Standard::Iso {
            close_point(leader, polar(-30.0, 1.0));
        }
        let tip = arrow_axes(&primitives)[0].0;
        close_point(tip, [leader[0] * radius, leader[1] * radius]);
        let tip_angle = leader[1].atan2(leader[0]);
        let extensions = arcs(&primitives);
        assert_eq!(extensions.len(), 1, "{case}: one extension arc");
        let (centre, arc_radius, start, end) = extensions[0];
        close_point(centre, [0.0, 0.0]);
        assert!((arc_radius - radius).abs() <= 1e-9);
        assert!(
            (end - (0.0 - 1.0 / radius)).abs() <= 1e-9,
            "{case}: ends 1 mm short of the 0 degree end"
        );
        assert!(
            (start - (tip_angle - 2.0 / radius)).abs() <= 1e-9,
            "{case}: starts 2 mm past the tip"
        );
    }

    // Past the 90 degree end the extension grows from that end.
    let mirror = radial(
        Standard::Iso,
        polar(120.0, 20.0),
        &plain("R10"),
        radius,
        false,
        Some((0.0, HALF_PI)),
    );
    assert_clear(&mirror, "ISO text at 120 degrees");
    let extensions = arcs(&mirror);
    assert_eq!(extensions.len(), 1);
    let (_, _, start, end) = extensions[0];
    assert!(
        (start - (HALF_PI + 1.0 / radius)).abs() <= 1e-9,
        "starts 1 mm past the 90 degree end"
    );
    assert!(
        (end - (120.0_f64.to_radians() + 2.0 / radius)).abs() <= 1e-9,
        "ends 2 mm past the tip"
    );

    let inside = radial(
        Standard::Iso,
        polar(45.0, 20.0),
        &plain("R10"),
        radius,
        false,
        Some((0.0, HALF_PI)),
    );
    assert!(
        arcs(&inside).is_empty(),
        "inside the sweep no extension is drawn"
    );
}

#[test]
fn a_diameter_tail_and_inside_text_clear_the_label() {
    for standard in [Standard::Iso, Standard::Ansi] {
        for (text_at, case) in [
            ([25.0, 10.0], "outside"),
            ([-20.0, -12.0], "outside left"),
            ([3.0, 2.0], "inside"),
        ] {
            let primitives = radial(standard, text_at, &plain("Ø20"), 10.0, true, None);
            let case = format!("{standard:?} diameter {case}");
            assert_clear(&primitives, &case);
            assert_eq!(arrow_axes(&primitives).len(), 2, "{case}: two arrows");
        }
    }
}

#[test]
fn an_angle_arc_clears_its_text() {
    for sweep in [30.0, 120.0] {
        let text_at = polar(sweep * 0.5, 30.0);
        for standard in [Standard::Iso, Standard::Ansi] {
            let primitives = angle_dimension(standard, sweep, text_at);
            let case = format!("{standard:?} angle {sweep}");
            assert_clear(&primitives, &case);
            let drawn = arcs(&primitives);
            match standard {
                Standard::Iso => assert_eq!(drawn.len(), 1, "{case}: one arc"),
                Standard::Ansi => {
                    assert_eq!(drawn.len(), 2, "{case}: the arc breaks around the text")
                }
            }
        }
    }
    // Text read upside the vertex (below the sheet x axis) still lifts away
    // from it.
    let primitives = angle_dimension(Standard::Iso, 120.0, polar(-60.0, 30.0));
    assert_clear(&primitives, "ISO angle text past the sweep");
}

#[test]
fn stacked_tolerance_follows_the_main_text() {
    let symmetric = Label {
        main: "R10".to_string(),
        suffix: Some("±0.1".to_string()),
        above: None,
        below: None,
    };
    let limits = Label {
        main: "R10".to_string(),
        suffix: None,
        above: Some("+0.1".to_string()),
        below: Some("-0.2".to_string()),
    };
    for standard in [Standard::Iso, Standard::Ansi] {
        for (body, name) in [(&symmetric, "symmetric"), (&limits, "limits")] {
            for degrees in [30.0, 200.0] {
                let primitives = radial(standard, polar(degrees, 25.0), body, 10.0, false, None);
                let case = format!("{standard:?} {name} at {degrees}");
                assert_clear(&primitives, &case);
                let boxes = text_boxes(&primitives);
                let main = &boxes[0];
                for small in &boxes[1..] {
                    let offset = main.local(small.at);
                    assert!(
                        (offset[0] - (main.width + 0.5)).abs() <= 1e-9,
                        "{case}: the small text starts 0.5 mm after the main text"
                    );
                }
                if name == "symmetric" {
                    assert!(
                        main.local(boxes[1].at)[1].abs() <= 1e-9,
                        "{case}: shares the baseline"
                    );
                }
            }
        }
    }
    // A linear ANSI break covers the tolerance text too.
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def([20.0, 10.0]);
    let context = DimensionContext {
        standard: Standard::Ansi,
        ..test_context(&def, &placement, &store)
    };
    let mut pen = Pen::new(&context);
    pen.two_points(&symmetric, [0.0, 0.0], [40.0, 0.0], Some([1.0, 0.0]), &[]);
    assert_clear(&pen.primitives, "ANSI linear with a tolerance");
}

#[test]
fn the_overlap_check_sees_a_stroke_through_a_text() {
    let text_box = TextBox {
        at: [0.0, 0.0],
        dir: [1.0, 0.0],
        up: [0.0, 1.0],
        width: 10.0,
        height: H,
        angle: 0.0,
    };
    assert!(
        text_box.crossed_by([-5.0, 1.0], [15.0, 1.0]),
        "a line across it"
    );
    assert!(
        text_box.crossed_by([4.0, 1.0], [6.0, 1.0]),
        "a line inside it"
    );
    assert!(
        text_box.crossed_by([5.0, -5.0], [5.0, 5.0]),
        "a line up through it"
    );
    assert!(
        !text_box.crossed_by([-5.0, 5.0], [15.0, 5.0]),
        "a line above it"
    );
    assert!(
        !text_box.crossed_by([11.0, -5.0], [11.0, 5.0]),
        "a line beside it"
    );
}

#[test]
fn ansi_text_near_the_rim_or_the_centre_still_clears_its_strokes() {
    // The label covers the rim point toward the text, where neither arrow
    // side is clear: the leader turns until it passes beside the label.
    for (body, diameter) in [("R10", false), ("Ø20", true)] {
        for text_at in [[8.0, 0.0], [-8.0, 0.0], [12.0, 0.0], [7.0, 3.0]] {
            let primitives = radial(Standard::Ansi, text_at, &plain(body), 10.0, diameter, None);
            let case = format!("ANSI {body} at {text_at:?}");
            assert_clear(&primitives, &case);
            let leader = lines(&primitives);
            assert_eq!(leader.len(), 1, "{case}: one unbroken leader {leader:?}");
            for (tip, axis) in arrow_axes(&primitives) {
                assert!(
                    (tip[0].hypot(tip[1]) - 10.0).abs() <= 1e-9,
                    "{case}: on the rim"
                );
                assert!(
                    on_ray(axis, unit(tip).unwrap()),
                    "{case}: the arrow is radial"
                );
                assert!(
                    on_ray(leader[0].1, unit(tip).unwrap()),
                    "{case}: on its leader"
                );
            }
        }
    }
    // Text close above a small circle: the landing leader would clip the
    // label's corner, so the leader passes under the text instead.
    let above = radial(Standard::Ansi, [0.0, 3.0], &plain("R0.5"), 0.5, false, None);
    assert_clear(&above, "ANSI text close above a small circle");
}

#[test]
fn a_fillet_corner_radius_keeps_its_text_off_the_leader() {
    // The reported screenshot: a quarter-arc fillet, ISO, text up-right.
    let primitives = radial(
        Standard::Iso,
        polar(30.0, 10.0),
        &plain("R3.60"),
        3.6,
        false,
        Some((0.0, HALF_PI)),
    );
    assert_clear(&primitives, "fillet R3.60");
}

#[test]
fn an_oblique_radius_off_its_sweep_overreaches_the_ellipse() {
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def(polar(-30.0, 25.0));
    let context = test_context(&def, &placement, &store);
    let mut pen = Pen::new(&context);
    let (u, v) = ([10.0, 0.0], [2.0, 5.0]);
    pen.ellipse(&plain("R10"), [0.0, 0.0], u, v, false, Some((0.0, HALF_PI)));
    assert_clear(&pen.primitives, "oblique radius");
    let leader = lines(&pen.primitives);
    assert_eq!(leader.len(), 1, "one straight leader");
    let toward = polar(-30.0, 1.0);
    assert!(
        on_ray(leader[0].1, toward),
        "the leader stays in the text direction"
    );
    let rim = Rim::ellipse([0.0, 0.0], u, v).unwrap();
    let tip = arrow_axes(&pen.primitives)[0].0;
    close_point(tip, rim.point(rim.parameter(toward)));
    let extension = pen
        .primitives
        .iter()
        .filter(|primitive| matches!(primitive, Primitive::EllipseArc { .. }))
        .count();
    assert_eq!(extension, 1, "one elliptical extension arc");
}

#[test]
fn an_ellipse_rim_matches_its_conjugate_diameters() {
    let (u, v) = ([10.0, 0.0], [2.0, 5.0]);
    let rim = Rim::ellipse([1.0, 2.0], u, v).unwrap();
    for step in 0..12 {
        let t = step as f64 * 0.5;
        let point = [
            1.0 + t.cos() * u[0] + t.sin() * v[0],
            2.0 + t.cos() * u[1] + t.sin() * v[1],
        ];
        let direction = unit([point[0] - 1.0, point[1] - 2.0]).unwrap();
        let reach = rim.reach(direction);
        close_point(
            [1.0 + direction[0] * reach, 2.0 + direction[1] * reach],
            point,
        );
        assert!((reach - ellipse_reach(u, v, direction)).abs() <= 1e-9);
        close_point(rim.point(rim.parameter(direction)), point);
    }
}

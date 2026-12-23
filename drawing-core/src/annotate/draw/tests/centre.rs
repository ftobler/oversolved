//! Centre marks and centre lines are chain lines built from real strokes, so
//! their gaps never land on the centre or on the outline.

use export_2d::pdf::{write_pdf, Page};
use export_2d::svg::{write_svg, Group, Mode};
use export_2d::{dxf, Drawing, Unit};

use super::*;

const PICK: &str = "m:m1";

type Stroke = ([f64; 2], [f64; 2]);

/// The lines drawn with one style, after checking each carries the pick.
fn strokes(primitives: &[Primitive], id: u32) -> Vec<Stroke> {
    primitives
        .iter()
        .filter(|primitive| primitive.style().id == id)
        .map(|primitive| {
            let Primitive::Line { a, b, style } = primitive else {
                panic!("a centre mark is lines, got {primitive:?}");
            };
            assert_eq!(style.pick.as_deref(), Some(PICK));
            assert_eq!(style.layer, "CENTER");
            (*a, *b)
        })
        .collect()
}

fn cross(scale: f64, radius: f64) -> Vec<Primitive> {
    let placement = Placement {
        scale,
        ..sheet_placement()
    };
    let centre = [0.0, 0.0];
    centre_mark(&placement, LastCentreMark::Cross { centre, radius }, PICK)
}

/// Each stroke's stations along `dir`, low end first, sorted along the line.
fn stations(strokes: &[Stroke], dir: [f64; 2]) -> Vec<[f64; 2]> {
    let along = |point: [f64; 2]| point[0] * dir[0] + point[1] * dir[1];
    let across = |point: [f64; 2]| point[0] * dir[1] - point[1] * dir[0];
    let mut out: Vec<[f64; 2]> = strokes
        .iter()
        .filter(|(a, b)| across(*a).abs() < 1e-9 && across(*b).abs() < 1e-9)
        .map(|(a, b)| [along(*a).min(along(*b)), along(*a).max(along(*b))])
        .collect();
    out.sort_by(|first, second| first[0].total_cmp(&second[0]));
    out
}

fn assert_close(got: &[[f64; 2]], want: &[[f64; 2]]) {
    assert_eq!(got.len(), want.len(), "{got:?} != {want:?}");
    for (got, want) in got.iter().flatten().zip(want.iter().flatten()) {
        assert!((got - want).abs() < 1e-6, "{got} != {want}");
    }
}

#[test]
fn an_arm_is_dash_dot_dash_where_there_is_room() {
    assert_close(
        &chain_arm(22.5),
        &[
            [0.0, 3.0],
            [4.0, 5.0],
            [6.0, 12.75],
            [13.75, 14.75],
            [15.75, 22.5],
        ],
    );
    assert_close(&chain_arm(9.5), &[[0.0, 3.0], [4.0, 5.0], [6.0, 9.5]]);
    assert_close(&chain_arm(7.5), &[[0.0, 3.0], [4.0, 7.5]]);
    assert_close(&chain_arm(5.5), &[[0.0, 1.0], [2.0, 5.5]]);
    assert_close(&chain_arm(4.5), &[[0.0, 4.5]]);
}

#[test]
fn an_arm_of_any_length_inks_the_centre_and_its_circle() {
    for step in 0..=1970 {
        let reach = 3.0 + f64::from(step) * 0.1;
        let pieces = chain_arm(reach);
        let inked = |station: f64| pieces.iter().any(|[a, b]| *a <= station && station <= *b);
        assert_eq!(pieces[0][0], 0.0, "{reach}: starts on the centre");
        assert_eq!(pieces[pieces.len() - 1][1], reach, "ends at its reach");
        assert!(inked(reach - style::CENTRE_MARK_ARM_MM), "{reach}: circle");
        assert!(pieces.iter().all(|[a, b]| b - a > 0.999), "{pieces:?}");
        for pair in pieces.windows(2) {
            let gap = pair[1][0] - pair[0][1];
            assert!((gap - style::CENTRE_GAP_MM).abs() < 1e-9, "{pieces:?}");
        }
    }
}

#[test]
fn an_arm_far_longer_than_a_sheet_stretches_its_dashes() {
    let pieces = chain_arm(1e6);
    assert_eq!(pieces.len(), 1 + 2 * style::CENTRE_REPEATS_MAX as usize);
    assert_eq!(pieces[pieces.len() - 1][1], 1e6);
}

#[test]
fn a_cross_is_the_same_chain_in_all_four_arms() {
    let marks = strokes(&cross(1.0, 20.0), style::CENTER_MARK);
    let expected = [
        [-22.5, -15.75],
        [-14.75, -13.75],
        [-12.75, -6.0],
        [-5.0, -4.0],
        [-3.0, 3.0],
        [4.0, 5.0],
        [6.0, 12.75],
        [13.75, 14.75],
        [15.75, 22.5],
    ];
    assert_eq!(marks.len(), 2 * expected.len());
    assert_close(&stations(&marks, [1.0, 0.0]), &expected);
    assert_close(&stations(&marks, [0.0, 1.0]), &expected);
}

#[test]
fn a_cross_depends_on_the_sheet_radius_not_on_the_scale() {
    assert_eq!(cross(1.0, 20.0), cross(2.0, 10.0));
}

#[test]
fn a_broken_arm_stays_clickable_in_its_gaps() {
    let hits = strokes(&cross(1.0, 20.0), style::CENTER_HIT);
    assert_close(&stations(&hits, [1.0, 0.0]), &[[-22.5, 22.5]]);
    assert_close(&stations(&hits, [0.0, 1.0]), &[[-22.5, 22.5]]);
    let small = cross(1.0, 2.0);
    assert_eq!(small.len(), 2, "an unbroken arm is its own hit area");
    assert_eq!(strokes(&small, style::CENTER_MARK).len(), 2);
}

#[test]
fn a_centre_line_is_the_same_chain_two_millimetres_past_the_face() {
    let dir = [0.6, 0.8];
    let mark = LastCentreMark::Line {
        centre: [0.0, 0.0],
        dir,
        reach: 20.5,
    };
    let line = centre_mark(&sheet_placement(), mark, PICK);
    let drawn = strokes(&line, style::CENTER_MARK);
    let arm = chain_arm(22.5);
    let mut expected: Vec<[f64; 2]> = arm.iter().skip(1).map(|[a, b]| [-b, -a]).collect();
    expected.reverse();
    expected.push([-arm[0][1], arm[0][1]]);
    expected.extend(&arm[1..]);
    assert_eq!(drawn.len(), expected.len(), "every stroke is on the axis");
    assert_close(&stations(&drawn, dir), &expected);
}

/// The number after each of `keys`: one written line's two ends.
fn numbers_after(text: &str, keys: [&str; 4]) -> Vec<f64> {
    keys.iter()
        .map(|key| {
            let (_, rest) = text.split_once(key).expect("the coordinate is written");
            let end = rest.find(['"', '\n']).unwrap_or(rest.len());
            rest[..end].trim().parse().expect("a number")
        })
        .collect()
}

#[test]
fn every_writer_breaks_a_mark_at_the_same_points() {
    let placement = Placement {
        at: [100.0, 80.0],
        ..sheet_placement()
    };
    let mark = LastCentreMark::Cross {
        centre: [0.0, 0.0],
        radius: 20.0,
    };
    let primitives = centre_mark(&placement, mark, PICK);
    let table = style::table();
    let expected: Vec<[f64; 4]> = strokes(&primitives, style::CENTER_MARK)
        .iter()
        .map(|(a, b)| [a[0], a[1], b[0], b[1]])
        .collect();
    let check = |writer: &str, got: Vec<Vec<f64>>| {
        assert_eq!(got.len(), expected.len(), "{writer}: one line per piece");
        for (got, want) in got.iter().flatten().zip(expected.iter().flatten()) {
            assert!((got - want).abs() < 1e-3, "{writer}: {got} != {want}");
        }
    };

    let group = Group {
        key: "dimensions:v1",
        primitives: &primitives,
    };
    let svg = write_svg([200.0, 160.0], &[group], &table, Mode::Export);
    assert!(!svg.contains("stroke-dasharray"), "{svg}");
    check(
        "svg",
        svg.lines()
            .filter(|line| line.starts_with("<line"))
            .map(|line| numbers_after(line, ["x1=\"", "y1=\"", "x2=\"", "y2=\""]))
            .collect(),
    );

    let page = Page {
        label: "s1".to_string(),
        size_mm: [200.0, 160.0],
        primitives: primitives.clone(),
    };
    let pdf = String::from_utf8(write_pdf(&[page], &table, "").bytes).expect("an ASCII PDF");
    let points: Vec<f64> = pdf
        .lines()
        .filter_map(|line| line.strip_suffix(" m").or(line.strip_suffix(" l")))
        .flat_map(|line| line.split(' '))
        .map(|value| value.parse::<f64>().expect("a number") * 25.4 / 72.0)
        .collect();
    check("pdf", points.chunks(4).map(<[f64]>::to_vec).collect());

    let mut drawing = Drawing::new(Unit::Millimetre, primitives);
    drawing.styles = Some(table);
    let centre_only = ["CENTER".to_string()];
    for layers in [None, Some(&centre_only[..])] {
        let dxf = dxf::write_dxf_filtered(&drawing, layers);
        let (_, entities) = dxf.split_once("\nENTITIES\n").expect("the entities");
        let (entities, _) = entities.split_once("\nENDSEC\n").expect("their end");
        let lines: Vec<&str> = entities.split("AcDbLine\n").skip(1).collect();
        check(
            "dxf",
            lines
                .iter()
                .map(|line| {
                    let line = format!("\n{line}");
                    numbers_after(&line, ["\n10\n", "\n20\n", "\n11\n", "\n21\n"])
                })
                .collect(),
        );
        assert_eq!(
            entities.matches("\n6\nContinuous\n").count(),
            expected.len(),
            "a piece is solid on the dashed CENTER layer"
        );
    }
}

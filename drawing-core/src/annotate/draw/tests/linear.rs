//! Linear dimensions (two points, point to line, parallel lines) with their
//! text between the extension lines keep inside arrows on a line that ends at
//! the extension lines; text moved past an extension line turns the arrows
//! outside and runs the dimension line on to the text.

use super::radial::assert_clear;
use super::*;

const H: f64 = style::DIM_TEXT_HEIGHT_MM;
/// One arrowhead plus its tail: how far the line runs past an outside arrow.
const TAIL: f64 = 3.0 + style::OUTSIDE_ARROW_TAIL_MM;

fn pen_for<'a>(
    standard: Standard,
    def: &'a DimensionDef,
    placement: &'a Placement,
    store: &'a ResolutionStore,
) -> DimensionContext<'a> {
    DimensionContext {
        standard,
        ..test_context(def, placement, store)
    }
}

fn linear(
    standard: Standard,
    text_at: [f64; 2],
    body: &str,
    a: [f64; 2],
    b: [f64; 2],
    line: Option<[f64; 2]>,
) -> Vec<Primitive> {
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def(text_at);
    let context = pen_for(standard, &def, &placement, &store);
    let mut pen = Pen::new(&context);
    pen.two_points(&label(body), a, b, line, &[]);
    pen.primitives
}

fn point_to_line(
    standard: Standard,
    text_at: [f64; 2],
    point: [f64; 2],
    line: Line2,
) -> Vec<Primitive> {
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def(text_at);
    let context = pen_for(standard, &def, &placement, &store);
    let mut pen = Pen::new(&context);
    pen.point_line(&label("20"), point, line);
    pen.primitives
}

fn horizontal(y: f64) -> Line2 {
    Line2 {
        point: [0.0, y],
        dir: [1.0, 0.0],
    }
}

fn width(body: &str) -> f64 {
    text::width(body, H)
}

/// The arrowhead whose tip is `tip`, as its unit pointing direction.
fn arrow_at(primitives: &[Primitive], tip: [f64; 2]) -> [f64; 2] {
    let axes = arrow_axes(primitives);
    let (_, axis) = axes
        .iter()
        .find(|(at, _)| distance(*at, tip) <= 1e-9)
        .unwrap_or_else(|| panic!("no arrow tip at {tip:?} in {axes:?}"));
    unit(*axis).expect("a real arrowhead")
}

fn assert_points(direction: [f64; 2], expected: [f64; 2], what: &str) {
    assert!(
        distance(direction, expected) <= 1e-9,
        "{what}: expected to point {expected:?}, points {direction:?}"
    );
}

/// The one line that holds both `from` and `to` as its ends, within `tol`.
fn assert_run(primitives: &[Primitive], from: [f64; 2], to: [f64; 2], tol: f64) {
    let lines = line_segments(primitives);
    let found = lines.iter().any(|(a, b)| {
        (distance(*a, from) <= tol && distance(*b, to) <= tol)
            || (distance(*a, to) <= tol && distance(*b, from) <= tol)
    });
    assert!(found, "missing line {from:?} -> {to:?} in {lines:?}");
}

#[test]
fn a_linear_text_inside_keeps_inside_arrows() {
    let primitives = linear(
        Standard::Iso,
        [14.1, 10.0],
        "28.20",
        [0.0, 0.0],
        [28.2, 0.0],
        Some([1.0, 0.0]),
    );
    assert_points(
        arrow_at(&primitives, [0.0, 10.0]),
        [-1.0, 0.0],
        "left arrow",
    );
    assert_points(
        arrow_at(&primitives, [28.2, 10.0]),
        [1.0, 0.0],
        "right arrow",
    );
    assert_line(&line_segments(&primitives), [0.0, 10.0], [28.2, 10.0]);
    assert_eq!(
        line_segments(&primitives).len(),
        3,
        "two extensions and the line"
    );
    assert_clear(&primitives, "ISO text inside");
}

#[test]
fn a_linear_text_outside_flips_its_arrows_and_runs_the_line_under_it_iso() {
    let t = 40.0;
    let primitives = linear(
        Standard::Iso,
        [t, 10.0],
        "28.20",
        [0.0, 0.0],
        [28.2, 0.0],
        Some([1.0, 0.0]),
    );
    assert_points(arrow_at(&primitives, [0.0, 10.0]), [1.0, 0.0], "left arrow");
    assert_points(
        arrow_at(&primitives, [28.2, 10.0]),
        [-1.0, 0.0],
        "right arrow",
    );
    let end = t + width("28.20") * 0.5 + LABEL_GAP_MM;
    assert_run(&primitives, [-TAIL, 10.0], [end, 10.0], 1e-9);
    assert_eq!(line_segments(&primitives).len(), 3, "one continuous line");
    assert_clear(&primitives, "ISO text outside high");
}

#[test]
fn a_linear_text_outside_on_the_low_side_flips_the_same_way() {
    let t = -15.0;
    let primitives = linear(
        Standard::Iso,
        [t, 10.0],
        "28.20",
        [0.0, 0.0],
        [28.2, 0.0],
        Some([1.0, 0.0]),
    );
    assert_points(arrow_at(&primitives, [0.0, 10.0]), [1.0, 0.0], "left arrow");
    assert_points(
        arrow_at(&primitives, [28.2, 10.0]),
        [-1.0, 0.0],
        "right arrow",
    );
    let start = t - width("28.20") * 0.5 - LABEL_GAP_MM;
    assert_run(&primitives, [start, 10.0], [28.2 + TAIL, 10.0], 1e-9);
    assert_clear(&primitives, "ISO text outside low");
}

#[test]
fn a_linear_text_outside_flips_its_arrows_and_stops_short_of_it_ansi() {
    let t = 40.0;
    let primitives = linear(
        Standard::Ansi,
        [t, 10.0],
        "28.20",
        [0.0, 0.0],
        [28.2, 0.0],
        Some([1.0, 0.0]),
    );
    assert_points(arrow_at(&primitives, [0.0, 10.0]), [1.0, 0.0], "left arrow");
    assert_points(
        arrow_at(&primitives, [28.2, 10.0]),
        [-1.0, 0.0],
        "right arrow",
    );
    let near_edge = t - width("28.20") * 0.5;
    assert_run(&primitives, [-TAIL, 10.0], [near_edge - 1.0, 10.0], 0.1);
    assert_clear(&primitives, "ANSI text outside");
}

#[test]
fn text_straddling_an_extension_line_counts_as_outside() {
    let w = width("28.20");
    for standard in [Standard::Iso, Standard::Ansi] {
        let primitives = linear(
            standard,
            [28.2 - w * 0.5 + 0.5, 10.0],
            "28.20",
            [0.0, 0.0],
            [28.2, 0.0],
            Some([1.0, 0.0]),
        );
        assert_points(arrow_at(&primitives, [0.0, 10.0]), [1.0, 0.0], "left arrow");
        assert_points(
            arrow_at(&primitives, [28.2, 10.0]),
            [-1.0, 0.0],
            "right arrow",
        );
        // No overlap check: text straddling an extension line lies on that
        // line by definition, and ANSI's outside arrow sits under it too.
    }
}

#[test]
fn an_aligned_diagonal_dimension_flips_along_its_own_line() {
    // Anchors 50 apart along (0.6, 0.8); the text sits 15 past the second
    // anchor and 10 off the line.
    let u = [0.6, 0.8];
    let n = [-0.8, 0.6];
    let text_at = [
        30.0 + u[0] * 15.0 + n[0] * 10.0,
        40.0 + u[1] * 15.0 + n[1] * 10.0,
    ];
    let primitives = linear(Standard::Iso, text_at, "50", [0.0, 0.0], [30.0, 40.0], None);
    let da = [n[0] * 10.0, n[1] * 10.0];
    let db = [30.0 + da[0], 40.0 + da[1]];
    assert_points(arrow_at(&primitives, da), u, "first arrow");
    assert_points(arrow_at(&primitives, db), [-u[0], -u[1]], "second arrow");
    let reach = 65.0 + width("50") * 0.5 + LABEL_GAP_MM;
    assert_run(
        &primitives,
        [da[0] - u[0] * TAIL, da[1] - u[1] * TAIL],
        [da[0] + u[0] * reach, da[1] + u[1] * reach],
        1e-9,
    );
    assert_clear(&primitives, "aligned diagonal outside");
}

#[test]
fn a_point_to_line_dimension_runs_across_the_gap_to_the_perpendicular_foot() {
    // The line's stored point is not under the point: the foot is (10, 0).
    let primitives = point_to_line(Standard::Iso, [-10.0, 10.0], [10.0, 20.0], horizontal(0.0));
    let lines = line_segments(&primitives);
    assert_line(&lines, [-10.0, 0.0], [-10.0, 20.0]);
    assert_line(&lines, [9.0, 0.0], [-12.0, 0.0]);
    assert_line(&lines, [9.0, 20.0], [-12.0, 20.0]);
    assert_points(
        arrow_at(&primitives, [-10.0, 0.0]),
        [0.0, -1.0],
        "foot arrow",
    );
    assert_points(
        arrow_at(&primitives, [-10.0, 20.0]),
        [0.0, 1.0],
        "point arrow",
    );
    assert_clear(&primitives, "point to line inside");
}

#[test]
fn a_point_straight_above_the_line_point_is_not_degenerate() {
    let line = Line2 {
        point: [10.0, 0.0],
        dir: [1.0, 0.0],
    };
    let primitives = point_to_line(Standard::Iso, [10.0, 10.0], [10.0, 20.0], line);
    assert_line(&line_segments(&primitives), [10.0, 0.0], [10.0, 20.0]);
}

#[test]
fn point_line_and_parallel_lines_flip_the_same_way() {
    let t = 30.0;
    let reach = t + width("20") * 0.5 + LABEL_GAP_MM;
    let primitives = point_to_line(Standard::Iso, [-10.0, t], [10.0, 20.0], horizontal(0.0));
    assert_points(
        arrow_at(&primitives, [-10.0, 0.0]),
        [0.0, 1.0],
        "foot arrow",
    );
    assert_points(
        arrow_at(&primitives, [-10.0, 20.0]),
        [0.0, -1.0],
        "point arrow",
    );
    assert_run(&primitives, [-10.0, -TAIL], [-10.0, reach], 1e-9);
    assert_clear(&primitives, "point to line outside");

    let t = 50.0;
    let reach = t + width("35") * 0.5 + LABEL_GAP_MM;
    let primitives = parallel_primitives([-10.0, t], horizontal(0.0), horizontal(35.0), None, None);
    assert_points(
        arrow_at(&primitives, [-10.0, 0.0]),
        [0.0, 1.0],
        "first arrow",
    );
    assert_points(
        arrow_at(&primitives, [-10.0, 35.0]),
        [0.0, -1.0],
        "second arrow",
    );
    assert_run(&primitives, [-10.0, -TAIL], [-10.0, reach], 1e-9);
    assert_clear(&primitives, "parallel lines outside");
}

#[test]
fn a_narrow_dimension_puts_its_arrows_outside() {
    let primitives = linear(
        Standard::Iso,
        [2.0, 10.0],
        "4",
        [0.0, 0.0],
        [4.0, 0.0],
        Some([1.0, 0.0]),
    );
    assert_points(arrow_at(&primitives, [0.0, 10.0]), [1.0, 0.0], "left arrow");
    assert_points(
        arrow_at(&primitives, [4.0, 10.0]),
        [-1.0, 0.0],
        "right arrow",
    );
    assert_run(&primitives, [-TAIL, 10.0], [4.0 + TAIL, 10.0], 1e-9);
}

#[test]
fn the_reported_28_20_dragged_right_past_its_extension_line_flips() {
    // The screenshot: the label dragged just clear of the right extension
    // line used to float with no line under it.
    let t = 28.2 + width("28.20") * 0.5 + 2.0;
    let primitives = linear(
        Standard::Iso,
        [t, -12.0],
        "28.20",
        [0.0, 0.0],
        [28.2, 0.0],
        Some([1.0, 0.0]),
    );
    assert_points(
        arrow_at(&primitives, [28.2, -12.0]),
        [-1.0, 0.0],
        "right arrow",
    );
    let end = t + width("28.20") * 0.5 + LABEL_GAP_MM;
    assert_run(&primitives, [-TAIL, -12.0], [end, -12.0], 1e-9);
    assert_clear(&primitives, "reported drag");
}

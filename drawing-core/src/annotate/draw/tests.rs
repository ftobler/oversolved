use super::*;
use crate::annotate::{DimensionContext, Label};
use crate::doc::features::{
    Anchor, AnchorRole, DimKind, DimensionDef, NamedView, SourceKind, SourceRef,
};
use crate::doc::refs::Ref;
use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::resolutions::ResolutionStore;
use crate::style::LineOptions;

mod centre;
mod linear;
mod radial;
mod tight;

/// A view whose model coordinates are sheet millimetres.
fn sheet_placement() -> Placement {
    Placement {
        id: "v1".to_string(),
        projection_view: "v1".to_string(),
        sheet: "s1".to_string(),
        source: SourceRef {
            doc_id: "part-demo".to_string(),
            kind: SourceKind::Part,
        },
        frame: ViewFrame::named(NamedView::Front),
        at: [0.0, 0.0],
        scale: 1.0,
        box_centre: [0.0, 0.0],
        box_size: [20.0, 20.0],
        origin_on_sheet: [0.0, 0.0],
        options: LineOptions::default(),
        algo: crate::doc::features::HlrAlgo::Exact,
        bodies: None,
        instances: None,
    }
}

fn test_def(text_at: [f64; 2]) -> DimensionDef {
    DimensionDef {
        view: Ref::new("v1"),
        kind: DimKind::Aligned,
        along: None,
        rays: None,
        space: None,
        a: Anchor {
            r#ref: "q1".to_string(),
            role: AnchorRole::Vertex,
            instance: None,
        },
        b: None,
        text_at,
        text: None,
        precision: None,
        tolerance: None,
        last: None,
    }
}

fn test_context<'a>(
    def: &'a DimensionDef,
    placement: &'a Placement,
    store: &'a ResolutionStore,
) -> DimensionContext<'a> {
    DimensionContext {
        id: "d1",
        def,
        projection: None,
        generation: None,
        source_doc_id: "part-demo",
        resolutions: store,
        placement,
        cut_depth: None,
        unit: crate::doc::features::LengthUnit::Mm,
        dimension_label: "Dimension 1".to_string(),
        view_label: "Front".to_string(),
        last: None,
    }
}

fn label(body: &str) -> Label {
    Label {
        main: body.to_string(),
        suffix: None,
        above: None,
        below: None,
    }
}

fn arrow_axes(primitives: &[Primitive]) -> Vec<([f64; 2], [f64; 2])> {
    primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::LwPolyline {
                points,
                closed: true,
                ..
            } if points.len() == 3 => {
                let base = [
                    (points[1][0] + points[2][0]) * 0.5,
                    (points[1][1] + points[2][1]) * 0.5,
                ];
                Some((points[0], [points[0][0] - base[0], points[0][1] - base[1]]))
            }
            _ => None,
        })
        .collect()
}

fn two_points_primitives(
    text_at: [f64; 2],
    a: [f64; 2],
    b: [f64; 2],
    line: Option<[f64; 2]>,
) -> Vec<Primitive> {
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def(text_at);
    let context = test_context(&def, &placement, &store);
    let mut pen = Pen::new(&context);
    pen.two_points(&label("35"), a, b, line, &[], [Element::Point; 2]);
    pen.primitives
}

fn parallel_primitives(
    text_at: [f64; 2],
    first: Line2,
    second: Line2,
    first_span: Option<[[f64; 2]; 2]>,
    second_span: Option<[[f64; 2]; 2]>,
) -> Vec<Primitive> {
    let placement = sheet_placement();
    let store = ResolutionStore::default();
    let def = test_def(text_at);
    let context = test_context(&def, &placement, &store);
    let mut pen = Pen::new(&context);
    pen.parallel_lines(&label("35"), first, second, first_span, second_span);
    pen.primitives
}

fn line_segments(primitives: &[Primitive]) -> Vec<([f64; 2], [f64; 2])> {
    primitives
        .iter()
        .filter_map(|primitive| match primitive {
            Primitive::Line { a, b, .. } => Some((*a, *b)),
            _ => None,
        })
        .collect()
}

fn close_point(actual: [f64; 2], expected: [f64; 2]) {
    assert!(
        (actual[0] - expected[0]).abs() <= 1e-9 && (actual[1] - expected[1]).abs() <= 1e-9,
        "expected {expected:?}, got {actual:?}"
    );
}

fn assert_line(lines: &[([f64; 2], [f64; 2])], expected_a: [f64; 2], expected_b: [f64; 2]) {
    let found = lines.iter().any(|(a, b)| {
        let forward = (a[0] - expected_a[0]).abs() <= 1e-9
            && (a[1] - expected_a[1]).abs() <= 1e-9
            && (b[0] - expected_b[0]).abs() <= 1e-9
            && (b[1] - expected_b[1]).abs() <= 1e-9;
        let reverse = (a[0] - expected_b[0]).abs() <= 1e-9
            && (a[1] - expected_b[1]).abs() <= 1e-9
            && (b[0] - expected_a[0]).abs() <= 1e-9
            && (b[1] - expected_a[1]).abs() <= 1e-9;
        forward || reverse
    });
    assert!(
        found,
        "missing line {expected_a:?} -> {expected_b:?} in {lines:?}"
    );
}

#[test]
fn a_vertical_dimension_keeps_its_arrows_vertical_when_the_picks_are_offset() {
    let primitives =
        two_points_primitives([-20.0, 17.5], [0.0, 0.0], [40.0, 35.0], Some([0.0, 1.0]));
    let axes = arrow_axes(&primitives);
    assert_eq!(axes.len(), 2);
    for (index, (tip, axis)) in axes.iter().enumerate() {
        assert!(axis[0].abs() <= 1e-9, "arrow {index} axis tilts: {axis:?}");
        let base = [tip[0] - axis[0], tip[1] - axis[1]];
        assert!(
            base[1] > 0.0 && base[1] < 35.0,
            "arrow {index} base is not inside the dimension line: {base:?}"
        );
    }
    close_point(axes[0].0, [-20.0, 0.0]);
    close_point(axes[1].0, [-20.0, 35.0]);
    assert!(axes[0].1[1] < 0.0, "the lower arrow points down");
    assert!(axes[1].1[1] > 0.0, "the upper arrow points up");
}

#[test]
fn a_horizontal_dimension_keeps_its_arrows_horizontal_when_the_picks_are_offset() {
    let primitives =
        two_points_primitives([17.5, 60.0], [0.0, 0.0], [35.0, 40.0], Some([1.0, 0.0]));
    let axes = arrow_axes(&primitives);
    assert_eq!(axes.len(), 2);
    for (index, (tip, axis)) in axes.iter().enumerate() {
        assert!(axis[1].abs() <= 1e-9, "arrow {index} axis tilts: {axis:?}");
        let base = [tip[0] - axis[0], tip[1] - axis[1]];
        assert!(
            base[0] > 0.0 && base[0] < 35.0,
            "arrow {index} base is not inside the dimension line: {base:?}"
        );
    }
    close_point(axes[0].0, [0.0, 60.0]);
    close_point(axes[1].0, [35.0, 60.0]);
    assert!(axes[0].1[0] < 0.0, "the left arrow points left");
    assert!(axes[1].1[0] > 0.0, "the right arrow points right");
}

#[test]
fn an_aligned_dimension_is_unchanged() {
    // The text stands off the middle of the anchor line, between the
    // extension lines, so the arrows stay inside.
    let primitives = two_points_primitives([0.0, 40.0], [0.0, 0.0], [40.0, 35.0], None);
    let axes = arrow_axes(&primitives);
    assert_eq!(axes.len(), 2);
    let length = (40.0_f64.powi(2) + 35.0_f64.powi(2)).sqrt();
    let direction = [40.0 / length, 35.0 / length];
    for (_, axis) in &axes {
        let cross = axis[0] * direction[1] - axis[1] * direction[0];
        assert!(cross.abs() <= 1e-9, "axis {axis:?} left the anchor line");
    }
    let dot = axes[0].1[0] * direction[0] + axes[0].1[1] * direction[1];
    assert!(dot < 0.0, "the first arrow points back toward its anchor");
    let dot = axes[1].1[0] * direction[0] + axes[1].1[1] * direction[1];
    assert!(dot > 0.0, "the second arrow points forward");
}

#[test]
fn a_zero_length_axis_dimension_does_not_panic() {
    let primitives = two_points_primitives([10.0, 10.0], [5.0, 5.0], [5.0, 5.0], Some([1.0, 0.0]));
    let axes = arrow_axes(&primitives);
    assert_eq!(axes.len(), 2);
    for (_, axis) in &axes {
        assert!(axis[0].hypot(axis[1]) > 0.5, "a real arrowhead: {axis:?}");
    }
}

#[test]
fn parallel_lines_draw_extension_lines_beyond_their_edges() {
    let first = Line2 {
        point: [0.0, 0.0],
        dir: [1.0, 0.0],
    };
    let second = Line2 {
        point: [30.0, 35.0],
        dir: [1.0, 0.0],
    };
    let first_span = Some([[0.0, 0.0], [10.0, 0.0]]);
    let second_span = Some([[30.0, 35.0], [50.0, 35.0]]);

    let outside = parallel_primitives([-10.0, 17.5], first, second, first_span, second_span);
    let lines = line_segments(&outside);
    assert_eq!(
        lines.len(),
        3,
        "the dimension line and two extensions: {lines:?}"
    );
    assert_line(&lines, [-10.0, 0.0], [-10.0, 35.0]);
    assert_line(&lines, [-2.0, 0.0], [-12.0, 0.0]);
    assert_line(&lines, [28.0, 35.0], [-12.0, 35.0]);

    let over_one = parallel_primitives([5.0, 17.5], first, second, first_span, second_span);
    let lines = line_segments(&over_one);
    assert_eq!(
        lines.len(),
        2,
        "one extension, for the second edge: {lines:?}"
    );
    assert_line(&lines, [5.0, 0.0], [5.0, 35.0]);
    assert_line(&lines, [28.0, 35.0], [3.0, 35.0]);
}

#[test]
fn a_vertical_dimension_between_pair_of_edges_keeps_its_arrows_vertical() {
    let primitives =
        two_points_primitives([-25.0, 17.5], [10.0, 0.0], [60.0, 35.0], Some([0.0, 1.0]));
    let axes = arrow_axes(&primitives);
    assert_eq!(axes.len(), 2);
    for (_, axis) in &axes {
        assert!(axis[0].abs() <= 1e-9, "arrow axis tilts: {axis:?}");
    }
}

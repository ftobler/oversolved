//! Where the section tool's cut line runs and what it snaps to.

use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::path::Path;

use crate::annotate::anchor::project;
use crate::doc::features::{
    Anchor, AnchorRole, HlrAlgo, LineOrientation, NamedView, SectionLine, SourceKind, SourceRef,
};
use crate::frames::ViewFrame;
use crate::layout::{synthetic_projection, Placement};
use crate::projection::{
    decode, Body, Curve2d, EdgeGeom, EdgeRow, FaceRow, Projection, Segment, SurfaceFacts,
};
use crate::section::line_coordinate;
use crate::section_tool::{section_line_at, SectionLineOption};
use crate::style::LineOptions;

const TOL: f64 = 2.0;

/// A plate 60 x 40 at 2:1, its model origin at sheet [40, 60].
fn placement() -> Placement {
    Placement {
        id: "v1".to_string(),
        projection_view: "v1".to_string(),
        sheet: "s1".to_string(),
        source: SourceRef {
            doc_id: "part-demo".to_string(),
            kind: SourceKind::Part,
        },
        frame: ViewFrame::named(NamedView::Front),
        at: [100.0, 100.0],
        scale: 2.0,
        box_centre: [30.0, 20.0],
        box_size: [60.0, 40.0],
        origin_on_sheet: [40.0, 60.0],
        options: LineOptions::default(),
        algo: HlrAlgo::Exact,
        bodies: None,
        instances: None,
    }
}

/// The sheet position of a model point in [`placement`].
fn sheet(x: f64, y: f64) -> [f64; 2] {
    [40.0 + 2.0 * x, 60.0 + 2.0 * y]
}

fn circle(center: [f64; 3], sweep: f64) -> EdgeGeom {
    EdgeGeom::Circle {
        center,
        radius: 5.0,
        axis: [0.0, 0.0, 1.0],
        x_axis: [1.0, 0.0, 0.0],
        angle_start: 0.0,
        angle_end: sweep,
    }
}

/// The plate's bottom edge from x 0 to 60, a hole at (20, 25), and a bore along
/// y at x 45.
fn plate() -> Projection {
    let mut projection = synthetic_projection(1.0, Vec::new());
    projection.strings = ["body", "bottom", "hole", "bore", "rim"]
        .map(str::to_string)
        .to_vec();
    projection.bodies = vec![Body {
        id: 0,
        instance_path: None,
    }];
    projection.edges = vec![
        EdgeRow {
            body: 0,
            query: 1,
            geom: EdgeGeom::Line {
                start: [0.0, 0.0, 0.0],
                end: [60.0, 0.0, 0.0],
            },
        },
        EdgeRow {
            body: 0,
            query: 2,
            geom: circle([20.0, 25.0, 0.0], TAU),
        },
        EdgeRow {
            body: 0,
            query: 4,
            geom: rim(TAU),
        },
    ];
    projection.faces = vec![FaceRow {
        body: 0,
        query: 3,
        facts: SurfaceFacts::Cylinder {
            origin: [45.0, 7.0, 3.0],
            axis: [0.0, -1.0, 0.0],
            radius: 4.0,
        },
    }];
    projection.segments = vec![
        Segment {
            class: 0x01,
            source_kind: 0,
            source: 0,
            curve: Curve2d::Line {
                p0: [0.0, 0.0],
                p1: [60.0, 0.0],
            },
        },
        drawn_circle(1, [20.0, 25.0], TAU),
    ];
    projection
}

/// The mouth of the plate's bore, a circle about the bore's own axis.
fn rim(sweep: f64) -> EdgeGeom {
    EdgeGeom::Circle {
        center: [45.0, 0.0, 3.0],
        radius: 4.0,
        axis: [0.0, 1.0, 0.0],
        x_axis: [1.0, 0.0, 0.0],
        angle_start: 0.0,
        angle_end: sweep,
    }
}

/// The visible segment of a face-on [`circle`].
fn drawn_circle(source: u32, center: [f64; 2], sweep: f64) -> Segment {
    Segment {
        class: 0x01,
        source_kind: 0,
        source,
        curve: Curve2d::Arc {
            center,
            radius: 5.0,
            angle_start: 0.0,
            angle_end: sweep,
        },
    }
}

fn fixture(name: &str) -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/{name}.dvp"));
    decode(&std::fs::read(path).expect("the fixture reads")).expect("the fixture decodes")
}

/// The option along the one cylinder of a fixture seen from above, asked for
/// with the pointer on its axis.
fn along_the_cylinder(name: &str) -> SectionLineOption {
    let mut placement = placement();
    placement.frame = ViewFrame::named(NamedView::Top);
    let projection = fixture(name);
    let origin = projection
        .faces
        .iter()
        .find_map(|face| match &face.facts {
            SurfaceFacts::Cylinder { origin, .. } => Some(*origin),
            _ => None,
        })
        .expect("a cylinder");
    let pointer = placement.model_to_sheet(project(placement.frame, origin));
    section_line_at(&placement, &projection, pointer, TOL).vertical
}

fn anchor(query: &str, role: AnchorRole) -> Anchor {
    Anchor {
        r#ref: query.to_string(),
        role,
        instance: None,
    }
}

fn through(option: &SectionLineOption) -> &Anchor {
    match &option.line {
        SectionLine::Through { anchor, .. } => anchor,
        SectionLine::At { .. } => panic!("the line snaps to nothing"),
    }
}

/// A free line: stored as `at`, at the pointer, and read back to the same place.
fn assert_free(option: &SectionLineOption, orientation: LineOrientation, pointer: [f64; 2]) {
    assert!(matches!(option.line, SectionLine::At { .. }), "{option:?}");
    assert_eq!(option.line.orientation(), orientation);
    assert_eq!(option.snapped, None);
    let placement = placement();
    let axis = orientation.position_axis();
    let drawn = placement.origin_on_sheet[axis] + option.coordinate;
    assert!((drawn - pointer[axis]).abs() < 1e-9);
    let stored = line_coordinate(&option.line, &placement, None).expect("a coordinate");
    assert!((stored - option.coordinate).abs() < 1e-9);
}

fn close(a: [f64; 2], b: [f64; 2]) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-9
}

#[test]
fn both_lines_run_through_a_circles_centre_near_the_click() {
    let [x, y] = sheet(20.0, 25.0);
    let at = section_line_at(&placement(), &plate(), [x + 1.5, y - 1.0], TOL);
    for (option, coordinate) in [(&at.vertical, 40.0), (&at.horizontal, 50.0)] {
        assert_eq!(*through(option), anchor("hole", AnchorRole::Center));
        assert!((option.coordinate - coordinate).abs() < 1e-9);
        assert!(close(option.snapped.expect("a mark"), [x, y]));
    }
    // The line crosses the whole picture and passes its edges.
    let [a, b] = at.vertical.segment;
    assert!(close(a, [x, 55.0]) && close(b, [x, 145.0]));
}

#[test]
fn the_snapped_line_is_drawn_where_the_stored_one_resolves() {
    let placement = placement();
    let pointer = sheet(20.3, 25.2);
    let at = section_line_at(&placement, &plate(), pointer, TOL);
    let stored = line_coordinate(&at.vertical.line, &placement, Some([20.0, 25.0]));
    assert_eq!(stored, Some(at.vertical.coordinate));
}

#[test]
fn one_axis_snaps_while_the_other_stays_free() {
    // In line with the hole in x, far from it in y.
    let [x, y] = sheet(20.5, 12.0);
    let at = section_line_at(&placement(), &plate(), [x, y], TOL);
    assert_eq!(*through(&at.vertical), anchor("hole", AnchorRole::Center));
    assert_free(&at.horizontal, LineOrientation::Horizontal, [x, y]);
}

#[test]
fn an_axis_seen_from_the_side_takes_only_the_line_along_it() {
    let [x, y] = sheet(45.4, 7.0);
    let at = section_line_at(&placement(), &plate(), [x, y], TOL);
    assert_eq!(*through(&at.vertical), anchor("bore", AnchorRole::Axis));
    assert!((at.vertical.coordinate - 90.0).abs() < 1e-9);
    assert!(
        close(at.vertical.snapped.expect("a mark"), [130.0, y]),
        "the mark is on the axis beside the pointer"
    );
    // The axis' own origin is no place a user can see.
    assert_free(&at.horizontal, LineOrientation::Horizontal, [x, y]);
}

#[test]
fn an_edge_gives_its_ends_and_middle_where_the_pointer_is_at_it() {
    for (x, role) in [
        (0.4, AnchorRole::Start),
        (59.7, AnchorRole::End),
        (30.5, AnchorRole::Mid),
    ] {
        let at = section_line_at(&placement(), &plate(), sheet(x, 0.3), TOL);
        assert_eq!(*through(&at.vertical), anchor("bottom", role));
    }
    // Above the edge its ends and middle no longer count.
    let pointer = sheet(30.5, 12.0);
    let at = section_line_at(&placement(), &plate(), pointer, TOL);
    assert_free(&at.vertical, LineOrientation::Vertical, pointer);
}

#[test]
fn a_hidden_edge_the_view_does_not_draw_gives_no_ends() {
    let mut projection = plate();
    projection.segments[0].class = 0x02;
    let mut placement = placement();
    placement.options.hidden_lines = false;
    let pointer = sheet(30.5, 0.3);
    let at = section_line_at(&placement, &projection, pointer, TOL);
    assert_free(&at.vertical, LineOrientation::Vertical, pointer);
}

#[test]
fn the_candidate_under_the_click_wins_over_one_only_in_line_with_it() {
    let mut projection = plate();
    projection.strings.push("other".to_string());
    projection.edges.push(EdgeRow {
        body: 0,
        query: 5,
        geom: circle([20.7, 8.0, 0.0], TAU),
    });
    projection.segments.push(drawn_circle(3, [20.7, 8.0], TAU));
    // Beside the line the upper hole is nearer, but the click is on the lower.
    let at = section_line_at(&placement(), &projection, sheet(20.2, 8.0), TOL);
    assert_eq!(*through(&at.vertical), anchor("other", AnchorRole::Center));
    // Between them the nearer cut wins.
    let at = section_line_at(&placement(), &projection, sheet(20.2, 16.0), TOL);
    assert_eq!(*through(&at.vertical), anchor("hole", AnchorRole::Center));
}

#[test]
fn a_fillets_centre_does_not_pull_the_line() {
    let mut projection = plate();
    projection.edges[1].geom = circle([20.0, 25.0, 0.0], FRAC_PI_2);
    projection.segments[1] = drawn_circle(1, [20.0, 25.0], FRAC_PI_2);
    // In line with the centre, but away from the arc and its ends.
    let pointer = sheet(20.2, 18.0);
    let at = section_line_at(&placement(), &projection, pointer, TOL);
    assert_free(&at.vertical, LineOrientation::Vertical, pointer);
    projection.edges[1].geom = circle([20.0, 25.0, 0.0], PI);
    let at = section_line_at(&placement(), &projection, pointer, TOL);
    assert_eq!(*through(&at.vertical), anchor("hole", AnchorRole::Center));
}

#[test]
fn a_fillets_axis_does_not_pull_the_line() {
    let mut projection = plate();
    let pointer = sheet(45.4, 20.0);
    let axis =
        |projection: &Projection| section_line_at(&placement(), projection, pointer, TOL).vertical;
    projection.edges[2].geom = rim(FRAC_PI_2);
    assert_free(&axis(&projection), LineOrientation::Vertical, pointer);
    // A half round is a slot's end, which has a centre worth cutting through.
    projection.edges[2].geom = rim(PI);
    assert_eq!(
        *through(&axis(&projection)),
        anchor("bore", AnchorRole::Axis)
    );
    // A circle on another axis says nothing about this face.
    projection.faces[0].facts = SurfaceFacts::Cylinder {
        origin: [45.0, 7.0, 9.0],
        axis: [0.0, -1.0, 0.0],
        radius: 4.0,
    };
    assert_free(&axis(&projection), LineOrientation::Vertical, pointer);
}

#[test]
fn a_real_fillet_gives_no_axis_and_a_real_hole_does() {
    if let SectionLine::Through { anchor, .. } = along_the_cylinder("fillet-block-top").line {
        assert_ne!(anchor.role, AnchorRole::Axis);
    }
    assert_eq!(
        through(&along_the_cylinder("box-hole-top")).role,
        AnchorRole::Axis
    );
}

#[test]
fn a_circle_the_view_does_not_draw_gives_no_centre() {
    let mut projection = plate();
    projection.segments[1].class = 0x02;
    let mut placement = placement();
    placement.options.hidden_lines = true;
    let pointer = sheet(20.2, 25.2);
    let at = section_line_at(&placement, &projection, pointer, TOL);
    assert_eq!(through(&at.vertical).role, AnchorRole::Center);
    placement.options.hidden_lines = false;
    let at = section_line_at(&placement, &projection, pointer, TOL);
    assert_free(&at.vertical, LineOrientation::Vertical, pointer);
    // The bore is out of sight as well, but its axis is still what a cut is for.
    let at = section_line_at(&placement, &projection, sheet(45.4, 20.0), TOL);
    assert_eq!(through(&at.vertical).role, AnchorRole::Axis);
}

#[test]
fn nothing_near_or_no_tolerance_leaves_the_line_free() {
    let pointer = sheet(33.0, 14.0);
    let at = section_line_at(&placement(), &plate(), pointer, TOL);
    assert_free(&at.vertical, LineOrientation::Vertical, pointer);
    assert_free(&at.horizontal, LineOrientation::Horizontal, pointer);
    // Alt passes no tolerance: even a click on the centre stays where it is.
    let on_centre = sheet(20.0, 25.0);
    let at = section_line_at(&placement(), &plate(), on_centre, 0.0);
    assert_free(&at.vertical, LineOrientation::Vertical, on_centre);
}

#[test]
fn an_assembly_line_names_its_instance_and_skips_what_the_view_hides() {
    let mut projection = plate();
    projection.strings.push("p1".to_string());
    projection.bodies[0].instance_path = Some(5);
    let pointer = sheet(20.2, 25.2);
    let mut placement = placement();
    let at = section_line_at(&placement, &projection, pointer, TOL);
    assert_eq!(through(&at.vertical).instance.as_deref(), Some("p1"));
    placement.instances = Some(vec!["p2".to_string()]);
    let at = section_line_at(&placement, &projection, pointer, TOL);
    assert_free(&at.vertical, LineOrientation::Vertical, pointer);
}

//! The minimum web counts distances through material only: a slot, a notch, a
//! step or a rounded corner is no web, a thin tab and the strip between two
//! holes are.

use sheet_core::model::*;
use sheet_core::recognize::web::min_web;
use sheet_core::{NoteCode, RefusalCode};
use std::f64::consts::PI;

#[path = "common/plate.rs"]
mod plate;
use plate::{plate_facts, plate_of, with_hole};

/// A closed outline through `points`. A point with a bulge starts a half circle
/// to the next one: 1 turns counter-clockwise, -1 clockwise, 0 is a line.
/// Edges are numbered from `first`.
fn path(points: &[(f64, f64, i8)], first: u32) -> FlatLoop {
    (0..points.len())
        .map(|i| {
            let (x0, y0, bulge) = points[i];
            let (x1, y1, _) = points[(i + 1) % points.len()];
            let source_edge = Some(first + i as u32);
            if bulge == 0 {
                return FlatCurve::Line {
                    a: [x0, y0],
                    b: [x1, y1],
                    source_edge,
                };
            }
            let centre = [(x0 + x1) / 2.0, (y0 + y1) / 2.0];
            let start_angle = (y0 - centre[1]).atan2(x0 - centre[0]);
            FlatCurve::Arc {
                centre,
                radius: (x1 - x0).hypot(y1 - y0) / 2.0,
                start_angle,
                end_angle: start_angle + PI * f64::from(bulge),
                ccw: bulge > 0,
                source_edge,
            }
        })
        .collect()
}

fn arc(centre: P2, radius: f64, from: f64, to: f64, edge: u32) -> FlatCurve {
    FlatCurve::Arc {
        centre,
        radius,
        start_angle: from,
        end_angle: to,
        ccw: to > from,
        source_edge: Some(edge),
    }
}

fn circle(x: f64, y: f64, radius: f64, edge: u32) -> FlatLoop {
    vec![arc([x, y], radius, 0.0, -2.0 * PI, edge)]
}

fn web(outer: &FlatLoop, holes: &[FlatLoop]) -> (f64, Vec<u32>) {
    let web = min_web(outer, holes, 1e-5).expect("a web");
    (web.width, web.edges)
}

fn assert_web(outer: &FlatLoop, holes: &[FlatLoop], width: f64, edges: &[u32]) {
    // The outline may run either way round.
    let mirrored: FlatLoop = outer.iter().rev().map(FlatCurve::reversed).collect();
    for outline in [outer, &mirrored] {
        let (got, mut named) = web(outline, holes);
        named.sort_unstable();
        assert!((got - width).abs() < 1e-9, "web {got} vs {width}");
        assert_eq!(named, edges);
    }
}

#[test]
fn a_slot_is_no_web_whatever_its_floor() {
    // A 1 wide slot from the top of a 40 x 20 plate, flat floor and round floor.
    // What counts is the plate below the slot: 5 to the floor.
    let slot = |floor: i8| {
        path(
            &[
                (0.0, 0.0, 0),
                (40.0, 0.0, 0),
                (40.0, 20.0, 0),
                (20.5, 20.0, 0),
                (20.5, 5.0, floor),
                (19.5, 5.0, 0),
                (19.5, 20.0, 0),
                (0.0, 20.0, 0),
            ],
            0,
        )
    };
    assert!((web(&slot(0), &[]).0 - 5.0).abs() < 1e-9);
    assert_web(&slot(-1), &[], 4.5, &[0, 4]);
}

#[test]
fn a_tapered_slot_with_a_flat_floor_is_no_web() {
    let outer = path(
        &[
            (0.0, 0.0, 0),
            (40.0, 0.0, 0),
            (40.0, 20.0, 0),
            (21.0, 20.0, 0),
            (20.5, 5.0, 0),
            (19.5, 5.0, 0),
            (19.0, 20.0, 0),
            (0.0, 20.0, 0),
        ],
        0,
    );
    assert!((web(&outer, &[]).0 - 5.0).abs() < 1e-9);
}

#[test]
fn a_thin_tab_is_a_web_with_every_kind_of_tip() {
    // A 1 wide tab, 10 tall, on a 40 x 20 plate.
    let tab = |tip: i8, narrower: f64| {
        path(
            &[
                (0.0, 0.0, 0),
                (40.0, 0.0, 0),
                (40.0, 20.0, 0),
                (20.5, 20.0, 0),
                (20.5 - narrower, 30.0, tip),
                (19.5 + narrower, 30.0, 0),
                (19.5, 20.0, 0),
                (0.0, 20.0, 0),
            ],
            0,
        )
    };
    let width = |outer: &FlatLoop| web(outer, &[]).0;
    assert!((width(&tab(0, 0.0)) - 1.0).abs() < 1e-9);
    assert!((width(&tab(1, 0.0)) - 1.0).abs() < 1e-9);
    // Tapered, the tip is the thinnest place and runs on the border.
    assert_web(&tab(0, 0.1), &[], 0.8, &[3, 5]);
}

#[test]
fn a_corner_a_step_and_a_split_edge_are_no_webs() {
    let r = 0.5;
    let quarter = PI / 2.0;
    let line = |a: P2, b: P2, edge: u32| FlatCurve::Line {
        a,
        b,
        source_edge: Some(edge),
    };
    // Round from the origin: a chamfer, a round, a step 0.5 high and an edge
    // cut into three pieces by the 0.5 between two vertices.
    let outer = vec![
        line([0.5, 0.0], [20.0, 0.0], 0),
        line([20.0, 0.0], [20.5, 0.0], 1),
        line([20.5, 0.0], [40.0 - r, 0.0], 2),
        arc([40.0 - r, r], r, -quarter, 0.0, 3),
        line([40.0, r], [40.0, 20.0], 4),
        line([40.0, 20.0], [20.0, 20.0], 5),
        line([20.0, 20.0], [20.0, 20.5], 6),
        line([20.0, 20.5], [0.0, 20.5], 7),
        line([0.0, 20.5], [0.0, 0.5], 8),
        line([0.0, 0.5], [0.5, 0.0], 9),
    ];
    let (width, _) = web(&outer, &[]);
    assert!((width - 20.0).abs() < 1e-9, "web {width}");
}

#[test]
fn holes_make_webs_with_each_other_and_with_the_edge() {
    let outer = path(
        &[
            (0.0, 0.0, 0),
            (40.0, 0.0, 0),
            (40.0, 20.0, 0),
            (0.0, 20.0, 0),
        ],
        0,
    );
    let holes = [circle(10.0, 10.0, 3.0, 10), circle(17.0, 10.0, 3.0, 11)];
    assert_web(&outer, &holes, 1.0, &[10, 11]);
    assert_web(&outer, &[circle(20.0, 3.5, 3.0, 10)], 0.5, &[0, 10]);
    // Two square holes corner to corner.
    let square = |x: f64, y: f64, first: u32| {
        path(
            &[
                (x, y, 0),
                (x, y + 4.0, 0),
                (x + 4.0, y + 4.0, 0),
                (x + 4.0, y, 0),
            ],
            first,
        )
    };
    let holes = [square(10.0, 8.0, 10), square(14.3, 12.4, 20)];
    let (width, _) = web(&outer, &holes);
    assert!((width - 0.5).abs() < 1e-9, "web {width}");
    // A narrow slotted hole is air across, whatever its width.
    let slotted = path(
        &[
            (15.0, 9.75, -1),
            (15.0, 10.25, 0),
            (25.0, 10.25, -1),
            (25.0, 9.75, 0),
        ],
        10,
    );
    assert!((web(&outer, &[slotted]).0 - 9.75).abs() < 1e-9);
}

/// The notes of a 100 x 60 x 2 plate with these holes.
fn min_web_notes(holes: &[(f64, f64, f64)]) -> Vec<Vec<u32>> {
    let mut facts = plate_facts();
    for (x, y, r) in holes {
        with_hole(&mut facts, *x, *y, *r);
    }
    let (out, _) = sheet_core::recognize(&facts).expect("the plate recognizes");
    assert_eq!(out.flat.holes.len(), holes.len());
    out.notes
        .iter()
        .filter(|n| n.code == NoteCode::MinWeb)
        .map(|n| {
            let mut edges = n.edges.clone();
            edges.sort_unstable();
            edges
        })
        .collect()
}

#[test]
fn the_note_names_both_edges_of_a_web_thinner_than_the_sheet() {
    // The plate has 12 edges, each hole adds its top rim and its bottom rim.
    let two_holes = [(20.0, 20.0, 3.0), (27.0, 20.0, 3.0)];
    assert_eq!(min_web_notes(&two_holes), vec![vec![12, 14]]);
    // Exactly as wide as the sheet is thick, with and without rounding noise.
    assert!(min_web_notes(&[(20.0, 20.0, 3.0), (28.0, 20.0, 3.0)]).is_empty());
    assert!(min_web_notes(&[(20.0, 20.0, 3.0), (28.0 - 1e-9, 20.0, 3.0)]).is_empty());
}

#[test]
fn a_flat_that_is_not_as_large_as_its_faces_is_refused() {
    let mut facts = plate_facts();
    facts.faces[0].area = 5990.0;
    let refusal = sheet_core::recognize(&facts).expect_err("the areas differ");
    assert_eq!(refusal.code, RefusalCode::FlatAreaMismatch);
    assert!((refusal.measured.unwrap() - 6000.0).abs() < 1e-6);
    assert!((refusal.expected.unwrap() - 5990.0).abs() < 1e-6);
}

/// A wrong arc is as wrong on a large sheet as on a small one: the check may
/// not get looser with the size of the sheet.
#[test]
fn a_large_sheet_does_not_hide_a_small_wrong_arc() {
    let mut facts = plate_of(2000.0, 1000.0, 1.0);
    for i in 0..20 {
        with_hole(&mut facts, 60.0 + 90.0 * f64::from(i), 500.0, 2.5);
    }
    let (out, _) = sheet_core::recognize(&facts).expect("the large plate is right");
    let want = 2e6 - 20.0 * PI * 6.25;
    assert!((out.flat.area - want).abs() < 1e-5);
    // The end of a slot of radius 1, in instead of out.
    facts.faces[0].area += PI;
    let refusal = sheet_core::recognize(&facts).expect_err("the areas differ");
    assert_eq!(refusal.code, RefusalCode::FlatAreaMismatch);
}

//! An angle dimension's sector follows its text until its rays are stored: two
//! crossing lines make four sectors, and the text reaches each of them
//! whichever anchor came first, reading the acute angle or its supplement as
//! the part sketcher does. Stored rays hold the value wherever the text goes.
//! Two edges that never touch meet where their lines cross. The fixture is the
//! model-space wedge in its front view: the bottom edge and the sloping top
//! edge, which never meet on the part.

use crate::doc::features::{DimensionDef, NamedView};
use crate::projection::{EdgeGeom, Projection, Vec3};

use super::model_space::{angle_def, close, named, value_of, wedge, RIGHT_HEIGHT};

const LEFT: Vec3 = [-1.0, 0.0, 0.0];
const RIGHT: Vec3 = [1.0, 0.0, 0.0];
/// Back along the slope (up and to the left) and on past the crossing.
const UP_SLOPE: Vec3 = [-30.0, 21.96 - RIGHT_HEIGHT, 0.0];
const DOWN_SLOPE: Vec3 = [30.0, RIGHT_HEIGHT - 21.96, 0.0];
/// The directions of the bottom and the slope each sector lies between.
const SECTORS: [[Vec3; 2]; 4] = [
    [LEFT, UP_SLOPE],
    [RIGHT, DOWN_SLOPE],
    [RIGHT, UP_SLOPE],
    [LEFT, DOWN_SLOPE],
];

/// Where the bottom edge's line (y = 0) meets the slope's line.
fn crossing() -> Vec3 {
    let drop = 21.96 - RIGHT_HEIGHT;
    [21.96 * 30.0 / drop, 0.0, 10.0]
}

fn acute() -> f64 {
    (21.96_f64 - RIGHT_HEIGHT).atan2(30.0).to_degrees()
}

fn holding(def: DimensionDef, rays: [Vec3; 2]) -> DimensionDef {
    DimensionDef {
        rays: Some(rays),
        ..def
    }
}

/// The wedge with one line edge replaced.
fn with_edge(name: &str, start: Vec3, end: Vec3) -> Projection {
    let mut projection = wedge();
    let index = projection
        .edges
        .iter()
        .position(|edge| projection.edge_query(edge) == Some(name))
        .expect("the edge is named");
    projection.edges[index].geom = EdgeGeom::Line { start, end };
    projection
}

#[test]
fn every_sector_between_two_edges_that_never_touch_is_reachable_from_either_order() {
    let projection = wedge();
    let front = named(&projection, NamedView::Front);
    for [a, b] in [["bottom", "slope"], ["slope", "bottom"]] {
        for (toward, expected) in
            SECTORS
                .into_iter()
                .zip([acute(), acute(), 180.0 - acute(), 180.0 - acute()])
        {
            let angle = angle_def(&front, a, b, crossing(), toward);
            close(value_of(&projection, &front, &angle), expected);
        }
    }
}

#[test]
fn held_rays_read_one_value_with_the_text_in_any_sector() {
    let projection = wedge();
    let front = named(&projection, NamedView::Front);
    for ([bottom, slope], expected) in [
        ([LEFT, UP_SLOPE], acute()),
        ([RIGHT, DOWN_SLOPE], acute()),
        ([RIGHT, UP_SLOPE], 180.0 - acute()),
        ([LEFT, DOWN_SLOPE], 180.0 - acute()),
    ] {
        for (a, b, rays) in [
            ("bottom", "slope", [bottom, slope]),
            ("slope", "bottom", [slope, bottom]),
        ] {
            for toward in SECTORS {
                let angle = holding(angle_def(&front, a, b, crossing(), toward), rays);
                close(value_of(&projection, &front, &angle), expected);
            }
        }
    }
}

#[test]
fn held_rays_survive_an_edge_that_a_rebuild_runs_the_other_way() {
    let start = [0.0, 21.96, 10.0];
    let end = [30.0, RIGHT_HEIGHT, 10.0];
    for projection in [
        with_edge("slope", start, end),
        with_edge("slope", end, start),
    ] {
        let front = named(&projection, NamedView::Front);
        for toward in SECTORS {
            let angle = holding(
                angle_def(&front, "bottom", "slope", crossing(), toward),
                [LEFT, UP_SLOPE],
            );
            close(value_of(&projection, &front, &angle), acute());
        }
    }
}

#[test]
fn a_held_angle_grows_past_ninety_with_its_part() {
    let corner = [0.0, 0.0, 10.0];
    let ray = |degrees: f64| {
        let turn = degrees.to_radians();
        [turn.cos(), turn.sin(), 0.0]
    };
    for degrees in [85.0, 95.0] {
        let [x, y, _] = ray(degrees);
        let projection = with_edge("left", corner, [20.0 * x, 20.0 * y, 10.0]);
        let front = named(&projection, NamedView::Front);
        for toward in [
            [RIGHT, ray(degrees)],
            [LEFT, ray(degrees)],
            [LEFT, ray(degrees + 180.0)],
        ] {
            let angle = holding(
                angle_def(&front, "bottom", "left", corner, toward),
                [RIGHT, ray(85.0)],
            );
            close(value_of(&projection, &front, &angle), degrees);
        }
    }
}

#[test]
fn a_held_wedge_reads_its_true_angle_from_every_sector_of_the_isometric() {
    let projection = wedge();
    let iso = named(&projection, NamedView::Iso);
    let up = [0.0, 1.0, 0.0];
    let down = [0.0, -1.0, 0.0];
    let corner = [0.0, 0.0, 10.0];
    for toward in [[RIGHT, up], [LEFT, up], [LEFT, down], [RIGHT, down]] {
        let right_angle = holding(
            angle_def(&iso, "bottom", "left", corner, toward),
            [RIGHT, up],
        );
        close(value_of(&projection, &iso, &right_angle), 90.0);
    }
    for toward in SECTORS {
        let shallow = holding(
            angle_def(&iso, "bottom", "slope", crossing(), toward),
            [LEFT, UP_SLOPE],
        );
        close(value_of(&projection, &iso, &shallow), acute());
    }
}

#[test]
fn a_side_square_to_its_stored_ray_follows_the_text() {
    let projection = wedge();
    let front = named(&projection, NamedView::Front);
    // The slope was re-picked from an edge that ran straight across it.
    let across = [21.96 - RIGHT_HEIGHT, 30.0, 0.0];
    for (toward, expected) in
        SECTORS
            .into_iter()
            .zip([acute(), acute(), 180.0 - acute(), 180.0 - acute()])
    {
        let angle = holding(
            angle_def(&front, "bottom", "slope", crossing(), toward),
            [LEFT, across],
        );
        close(value_of(&projection, &front, &angle), expected);
    }
}

#[test]
fn depth_in_a_stored_ray_does_not_turn_an_angle_measured_in_the_view_plane() {
    let projection = wedge();
    let front = named(&projection, NamedView::Front);
    for depth in [-50.0, 50.0] {
        let angle = holding(
            angle_def(&front, "bottom", "slope", crossing(), [RIGHT, UP_SLOPE]),
            [[-1.0, 0.0, depth], UP_SLOPE],
        );
        close(value_of(&projection, &front, &angle), acute());
    }
}

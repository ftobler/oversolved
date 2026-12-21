//! An angle dimension's sector follows its text: two crossing lines make four
//! sectors, and the text reaches each of them whichever anchor came first,
//! reading the acute angle or its supplement as the part sketcher does. Two
//! edges that never touch meet where their lines cross. The fixture is the
//! model-space wedge in its front view: the bottom edge and the sloping top
//! edge, which never meet on the part.

use crate::doc::features::NamedView;
use crate::projection::Vec3;

use super::model_space::{angle_def, close, named, value_of, wedge, RIGHT_HEIGHT};

/// Where the bottom edge's line (y = 0) meets the slope's line.
fn crossing() -> Vec3 {
    let drop = 21.96 - RIGHT_HEIGHT;
    [21.96 * 30.0 / drop, 0.0, 10.0]
}

#[test]
fn every_sector_between_two_edges_that_never_touch_is_reachable_from_either_order() {
    let projection = wedge();
    let front = named(&projection, NamedView::Front);
    let acute = (21.96_f64 - RIGHT_HEIGHT).atan2(30.0).to_degrees();
    let left = [-1.0, 0.0, 0.0];
    let right = [1.0, 0.0, 0.0];
    // Back along the slope (up and to the left) and on past the crossing.
    let up_slope = [-30.0, 21.96 - RIGHT_HEIGHT, 0.0];
    let down_slope = [30.0, RIGHT_HEIGHT - 21.96, 0.0];
    for [a, b] in [["bottom", "slope"], ["slope", "bottom"]] {
        for (toward, expected) in [
            ([left, up_slope], acute),
            ([right, down_slope], acute),
            ([right, up_slope], 180.0 - acute),
            ([left, down_slope], 180.0 - acute),
        ] {
            let angle = angle_def(&front, a, b, crossing(), toward);
            close(value_of(&projection, &front, &angle), expected);
        }
    }
}

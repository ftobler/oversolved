//! What the detail view tool asks while the user points: which spot of the part
//! is under the pointer, and how large its detail starts.

use serde::Serialize;

use crate::doc::features::Ratio;
use crate::doc::DrawingDoc;
use crate::layout::{view_ratio, Placement};

/// The scales a new detail starts at, the standard enlargements of ISO 5455 and
/// the two reductions a detail of a small-scale view needs.
const STARTING_SCALES: [Ratio; 7] = [
    Ratio(1, 5),
    Ratio(1, 2),
    Ratio(1, 1),
    Ratio(2, 1),
    Ratio(5, 1),
    Ratio(10, 1),
    Ratio(20, 1),
];

/// A sheet point as a detail of the view there would store it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct DetailSpot {
    /// Model units from the parent's projected model origin.
    pub center: [f64; 2],
    /// Sheet millimetres per model unit in the parent, what a radius measured on
    /// the sheet is divided by.
    pub mm_per_unit: f64,
    /// The scale a new detail starts at.
    pub scale: Ratio,
}

pub fn detail_spot(doc: &DrawingDoc, parent: &Placement, at: [f64; 2]) -> DetailSpot {
    DetailSpot {
        center: parent.sheet_to_model(at),
        mm_per_unit: parent.scale,
        scale: starting_scale(view_ratio(doc, &parent.id)),
    }
}

/// The first standard scale at least twice the parent's, and past the last one
/// twice the parent's.
pub fn starting_scale(parent: Ratio) -> Ratio {
    let doubled = (2 * u64::from(parent.0), u64::from(parent.1));
    let enlarges = |scale: &Ratio| u64::from(scale.0) * doubled.1 >= doubled.0 * u64::from(scale.1);
    if let Some(standard) = STARTING_SCALES.into_iter().find(enlarges) {
        return standard;
    }
    let common = common_divisor(doubled.0, doubled.1);
    match u32::try_from(doubled.0 / common) {
        Ok(paper) => Ratio(paper, (doubled.1 / common) as u32),
        Err(_) => parent,
    }
}

fn common_divisor(a: u64, b: u64) -> u64 {
    if b == 0 {
        a
    } else {
        common_divisor(b, a % b)
    }
}

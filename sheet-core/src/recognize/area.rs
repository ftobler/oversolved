//! The flat's area against the folded faces. The outline is built from edges
//! only, so a wrongly mapped edge can still close; the faces' own areas are the
//! independent measure that catches it before anything is cut from the flat.

use super::flat::loop_area;
use super::{Classified, Recognition};
use crate::model::*;
use crate::refusal::*;

/// Slack on the area itself, for the face integral of a freeform-trimmed face.
const AREA_SLACK: f64 = 1e-5;

/// Refuse a flat whose area is not the developed area of its A faces.
pub fn check_area(rec: &Recognition<'_>, c: &Classified, flat: &FlatPattern) -> SheetResult<()> {
    let faces = developed_area(rec, c);
    // A form keeps its footprint in the flat, but the panel face around it
    // stops at the form's edge.
    let forms: f64 = flat
        .forms
        .iter()
        .map(|f| loop_area(&f.footprint).abs())
        .sum();
    let drawn = flat.area - forms;
    // An outline can be off by its tolerance all along its length. A freeform
    // edge is sampled at the shape's own tolerance when that is the wider one.
    let band = if rec.facts.imported {
        rec.tol.linear.max(rec.facts.shape_tol)
    } else {
        rec.tol.linear
    };
    let length: f64 = std::iter::once(&flat.outer)
        .chain(&flat.holes)
        .flatten()
        .map(FlatCurve::length)
        .sum();
    if (drawn - faces).abs() <= 2.0 * band * length + AREA_SLACK * faces {
        return Ok(());
    }
    Err(SheetRefusal::new(RefusalCode::FlatAreaMismatch).with_numbers(drawn, faces))
}

/// Every panel's A faces as they are, every bend's scaled from the A radius to
/// the neutral one.
fn developed_area(rec: &Recognition<'_>, c: &Classified) -> f64 {
    let area = |faces: &[u32]| -> f64 {
        faces
            .iter()
            .map(|f| rec.facts.faces[*f as usize].area)
            .sum()
    };
    let panels: f64 = c.panels.iter().map(|p| area(&p.sides[p.a_side])).sum();
    let bends: f64 = c
        .bends
        .iter()
        .map(|b| {
            let (faces, radius) = if b.a_is_inner {
                (&b.inner, b.inner_radius)
            } else {
                (&b.outer, b.outer_radius)
            };
            area(faces) * (b.inner_radius + b.k * rec.thickness) / radius
        })
        .sum();
    panels + bends
}

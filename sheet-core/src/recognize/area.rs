//! The flat's area against the folded faces. The outline is built from edges
//! only, so a wrongly mapped edge can still close; the faces' own areas are the
//! independent measure that catches it before anything is cut from the flat.

use super::flat::loop_area;
use super::{Classified, Recognition};
use crate::model::*;
use crate::refusal::*;

/// Rounding of the face integral. It is exact on lines and circles, so nothing
/// more may grow with the sheet, or a large one would hide a wrong small arc.
const ROUNDING: f64 = 1e-9;
/// The face integral's error at a freeform edge, as a part of the area between
/// the edge and its chord. Measured: at most 3e-3 on a plane, 2e-5 on a bend. An
/// edge drawn the wrong way is off by all of that area and is still caught.
const FREEFORM_EDGE_ERROR: f64 = 5e-3;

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
    let outline = || std::iter::once(&flat.outer).chain(&flat.holes).flatten();
    let length: f64 = outline().map(FlatCurve::length).sum();
    let freeform: f64 = outline().map(under_freeform).sum();
    let slack = 2.0 * band * length + ROUNDING * faces + FREEFORM_EDGE_ERROR * freeform;
    if (drawn - faces).abs() <= slack {
        return Ok(());
    }
    Err(SheetRefusal::new(RefusalCode::FlatAreaMismatch).with_numbers(drawn, faces))
}

/// The area a freeform edge spans: its length times how far it leaves its chord.
/// Nothing for a line or an arc.
fn under_freeform(curve: &FlatCurve) -> f64 {
    let FlatCurve::Spline { poles, .. } = curve else {
        return 0.0;
    };
    let (a, b) = (curve.start(), curve.end());
    let chord = [b[0] - a[0], b[1] - a[1]];
    let long = chord[0].hypot(chord[1]);
    let away = |p: &P2| {
        let d = [p[0] - a[0], p[1] - a[1]];
        if long > 0.0 {
            (chord[0] * d[1] - chord[1] * d[0]).abs() / long
        } else {
            d[0].hypot(d[1])
        }
    };
    curve.length() * spline_points(poles).iter().map(away).fold(0.0, f64::max)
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

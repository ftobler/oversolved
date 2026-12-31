//! The knurl patch a side view draws on a marked cylinder face.
//!
//! A knurl is no geometry either: the projection carries its row (the wall's
//! run, radius and mark) and the drawing derives a patch of thin lines in the
//! knurl's pattern at one end of the face. The patch's line spacing is fixed on
//! paper, not at the real pitch, and its length is capped on paper so a long
//! shaft stays readable. End views and oblique views draw nothing, and a hidden
//! face draws nothing even with hidden lines on.

use export_2d::{Primitive, Style};

use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::projection::{Curve2d, KnurlPattern, Projection, ThreadMark, ThreadRow};
use crate::render::PickTarget;
use crate::section_ends::EndsRequest;
use crate::style;

use super::anchor::{AnchorAnswer, AnchorClass, AnchorGeometry};
use super::model::{add3, cross, normalised, scale3, Model3};
use super::thread::{classify, on_sheet, row_allowed, side_visible, ThreadView};

const KNURL_SPACING_MM: f64 = 1.5;
const KNURL_PATCH_MM: f64 = 8.0;
const KNURL_PATCH_FRACTION: f64 = 0.4;
const KNURL_HELIX_TAN: f64 = 0.5773502691896257;

struct KnurlPatch {
    lines: Vec<Curve2d>,
    centre: [f64; 3],
}

fn knurl_mark(row: &ThreadRow) -> Option<KnurlPattern> {
    match &row.mark {
        ThreadMark::Knurl { pattern, .. } => Some(*pattern),
        _ => None,
    }
}

fn slopes(pattern: KnurlPattern) -> Vec<f64> {
    // The signs match KNURL_GLSL: diagonal_left tilts +tan30 in the shader's
    // phase = ridges*theta/tau + tilt*s, and because t falls as theta grows on
    // the visible half the projected ridge has the same slope here.
    match pattern {
        KnurlPattern::Straight => vec![0.0],
        KnurlPattern::DiagonalLeft => vec![KNURL_HELIX_TAN],
        KnurlPattern::DiagonalRight => vec![-KNURL_HELIX_TAN],
        KnurlPattern::Diamond => vec![KNURL_HELIX_TAN, -KNURL_HELIX_TAN],
    }
}

fn patch_of(
    projection: &Projection,
    row: &ThreadRow,
    frame: ViewFrame,
    scale: f64,
) -> Option<KnurlPatch> {
    let pattern = knurl_mark(row)?;
    let axis = normalised(row.axis)?;
    if classify(axis, projection.frame.dir)? != ThreadView::Side {
        return None;
    }
    if !side_visible(projection, row) {
        return None;
    }
    let across = normalised(cross(frame.n, axis))?;
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let spacing = KNURL_SPACING_MM / scale;
    let patch = (row.length * KNURL_PATCH_FRACTION).min(KNURL_PATCH_MM / scale);
    if !patch.is_finite() || patch <= 0.0 {
        return None;
    }
    let radius = row.wall;
    let mut lines = Vec::new();
    for slope in slopes(pattern) {
        let range_min = -radius - (slope * patch).max(0.0);
        let range_max = radius - (slope * patch).min(0.0);
        let mut c = range_min + spacing * 0.5;
        while c < range_max {
            let span = if slope.abs() <= 1e-12 {
                (c >= -radius && c <= radius).then_some((0.0, patch))
            } else {
                let first = (-radius - c) / slope;
                let second = (radius - c) / slope;
                let start = first.min(second).max(0.0);
                let end = first.max(second).min(patch);
                (end - start > 1e-12).then_some((start, end))
            };
            if let Some((start, end)) = span {
                let point = |s: f64| {
                    let t = c + slope * s;
                    add3(row.center, add3(scale3(axis, s), scale3(across, t)))
                };
                let p0 = super::anchor::project(frame, point(start));
                let p1 = super::anchor::project(frame, point(end));
                lines.push(Curve2d::Line { p0, p1 });
            }
            c += spacing;
        }
    }
    let centre = add3(row.center, scale3(axis, patch * 0.5));
    Some(KnurlPatch { lines, centre })
}

fn find_row<'a>(
    projection: &'a Projection,
    minted: &str,
    instance: Option<&str>,
) -> Option<(usize, &'a ThreadRow)> {
    projection.threads.iter().find_map(|row| {
        let face_index = row.face as usize;
        let face = projection.faces.get(face_index)?;
        (projection.body_matches_instance(face.body, instance)
            && projection.face_query(face) == Some(minted)
            && knurl_mark(row).is_some())
        .then_some((face_index, row))
    })
}

/// The patch lines one marked face draws, in the view's model 2D frame.
pub(crate) fn knurl_lines(
    projection: &Projection,
    placement: &Placement,
    row: &ThreadRow,
) -> Vec<Curve2d> {
    if !row_allowed(placement, projection, row) {
        return Vec::new();
    }
    patch_of(projection, row, placement.frame, placement.scale)
        .map(|patch| patch.lines)
        .unwrap_or_default()
}

/// The knurl pattern curves a leader can land on, in model 2D coordinates.
pub(crate) fn knurl_curves(
    projection: &Projection,
    placement: &Placement,
    minted: &str,
    instance: Option<&str>,
) -> Vec<Curve2d> {
    let Some((_, row)) = find_row(projection, minted, instance) else {
        return Vec::new();
    };
    knurl_lines(projection, placement, row)
}

/// A knurl face as an anchor answer, for resolving a stored note or a click.
pub(crate) fn knurl_anchor(
    projection: &Projection,
    frame: ViewFrame,
    minted: &str,
    instance: Option<&str>,
    scale: f64,
    placement: Option<&Placement>,
) -> Option<AnchorAnswer> {
    let (face_index, row) = find_row(projection, minted, instance)?;
    if placement.is_some_and(|placement| !row_allowed(placement, projection, row)) {
        return None;
    }
    let face = projection.faces.get(face_index)?;
    let patch = patch_of(projection, row, frame, scale);
    let axis = normalised(row.axis)?;
    let point3 = match patch {
        Some(patch) => patch.centre,
        None => add3(row.center, scale3(axis, row.length * 0.5)),
    };
    Some(AnchorAnswer::resolved(AnchorGeometry {
        point: super::anchor::project(frame, point3),
        line: None,
        circle: None,
        arc_span: None,
        span: None,
        axis: None,
        body: face.body,
        face: Some(face_index),
        class: AnchorClass::Point,
        thread: None,
        model: Model3::point(point3),
    }))
}

/// A view's derived knurl patches: one set of thin pattern lines per marked
/// face, each with a pick naming the face so a note can point at the pattern.
pub(crate) fn knurl_marks(
    placement: &Placement,
    projection: &Projection,
    ends: Option<&EndsRequest>,
) -> Vec<(Primitive, PickTarget)> {
    let mut marks = Vec::new();
    for row in &projection.threads {
        if knurl_mark(row).is_none() {
            continue;
        }
        if !row_allowed(placement, projection, row) {
            continue;
        }
        let Some(patch) = patch_of(projection, row, placement.frame, placement.scale) else {
            continue;
        };
        let Some(face) = projection.faces.get(row.face as usize) else {
            continue;
        };
        let Some(query) = projection.face_query(face) else {
            continue;
        };
        let instance = projection
            .bodies
            .get(face.body as usize)
            .and_then(|body| projection.body_instance_path(body));
        let pick = knurl_pick(&placement.id, instance, query);
        let target = PickTarget::Knurl {
            view: placement.id.clone(),
            face: query.to_string(),
            instance: instance.map(str::to_string),
        };
        for line in patch.lines {
            let curves = match ends {
                Some(ends) => ends.clip(&line, projection.unit_to_mm),
                None => vec![line],
            };
            for curve in curves {
                let style = Style::new(style::THIN, style::layer(style::THIN))
                    .with_pick(Some(pick.clone()));
                marks.extend(on_sheet(&curve, placement, style).map(|p| (p, target.clone())));
            }
        }
    }
    marks
}

/// The pick id of one knurled face's pattern patch.
pub(crate) fn knurl_pick(view: &str, instance: Option<&str>, face: &str) -> String {
    match instance {
        Some(path) => format!("h:{view}:{path}:{face}:knurl"),
        None => format!("h:{view}:{face}:knurl"),
    }
}
